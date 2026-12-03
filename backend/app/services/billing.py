"""Faturação ao cliente: quando cada marco de pagamento pode ser faturado.

Regras (pedido de 30/11/2026), por marco de `ProjectPaymentMilestone`:

- Adjudicação: logo que o projeto é criado na app;
- Entrada de Obra: quando a obra passa a Construção (ou um estado a seguir);
- Fim de Obra: quando passa a Entregue ao cliente (ou Certificado final);
- 30 dias após entrega (só obras com esta parcela no contrato): 30 dias depois
  de passar a Entregue ao cliente (data no histórico; sem ela, o fim da obra),
  ou logo que passe a Certificado final;
- Certificado final: Certificado final, ou certificado provisório da DGEG
  (data em Dados de licenciamento) com a obra já Entregue ao cliente.

Quando um marco ainda não faturado passa a poder ser faturado, o Financeiro
(papel `financeiro`) recebe uma notificação na app (sino), uma só vez por
marco e obra. A previsão usa o calendário de obras (datas de início e fim da
obra) para estimar quando os restantes marcos poderão ser faturados.
"""
from __future__ import annotations

import datetime as dt
import uuid
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal

from sqlalchemy import func
from sqlalchemy.orm import Session, joinedload

from app.config import get_settings
from app.models.identity import Role, User, UserRole
from app.models.notification import Notification
from app.models.project import Project, ProjectHistory
from app.models.project_costs import ProjectPaymentTerms, ProjectSalePrice
from app.models.project_data import ProjectLicensingData
from app.models.project_payments import (
    OPTIONAL_PAYMENT_MILESTONES,
    PAYMENT_MILESTONE_LABELS,
    PAYMENT_MILESTONES,
    POST_DELIVERY_DAYS,
    ProjectPaymentMilestone,
)
from app.security.perm import Perm
from app.security.permissions import AuthContext, can_view_project_payments, load_auth_context
from app.services.project_lifecycle import LIFECYCLE_FLOW, LIFECYCLE_STATUS_LABELS

KIND_BILLING_READY = "billing_ready"
FINANCE_ROLE = "financeiro"


def _rank(status: str | None) -> int:
    """Posição no fluxo normal (-1: sem estado ou On hold)."""
    return LIFECYCLE_FLOW.index(status) if status in LIFECYCLE_FLOW else -1


CONSTRUCTION = _rank("construcao")
DELIVERED = _rank("entregue_cliente")
CERTIFIED = _rank("certificado_final")


def billable_milestones(
    project: Project,
    provisional_certificate: dt.date | None,
    *,
    optional: set[str] | frozenset[str] = frozenset(),
    delivered_on: dt.date | None = None,
    today: dt.date | None = None,
) -> list[str]:
    """Marcos que, pelas regras, já podem ser faturados (faturados ou não).

    `optional`: marcos opcionais desta obra (ex.: `pos_entrega`)."""
    rank = _rank(project.lifecycle_status)
    ready = ["adjudicacao"]
    if rank >= CONSTRUCTION:
        ready.append("entrada_obra")
    if rank >= DELIVERED:
        ready.append("fim_obra")
    if "pos_entrega" in optional and rank >= DELIVERED:
        since = delivered_on or project.work_end_date
        if rank >= CERTIFIED or since is None or since + dt.timedelta(days=POST_DELIVERY_DAYS) <= (today or dt.date.today()):
            ready.append("pos_entrega")
    if rank >= CERTIFIED or (rank >= DELIVERED and provisional_certificate is not None):
        ready.append("certificado_final")
    return ready


def delivery_dates(db: Session, project_ids: list[uuid.UUID]) -> dict[uuid.UUID, dt.date]:
    """Última passagem de cada obra a Entregue ao cliente (histórico de estado)."""
    result: dict[uuid.UUID, dt.date] = {}
    for start in range(0, len(project_ids), 500):
        chunk = project_ids[start : start + 500]
        rows = (
            db.query(ProjectHistory.project_id, func.max(ProjectHistory.changed_at))
            .filter(
                ProjectHistory.project_id.in_(chunk),
                ProjectHistory.field_name == "lifecycle_status",
                ProjectHistory.new_value == "entregue_cliente",
            )
            .group_by(ProjectHistory.project_id)
        )
        for project_id, changed_at in rows:
            if changed_at is not None:
                result[project_id] = changed_at.date()
    return result


def _optional(db: Session, project_ids: list[uuid.UUID]) -> dict[uuid.UUID, set[str]]:
    from app.services.project_payments import optional_milestones_by_project

    return optional_milestones_by_project(db, project_ids)


def _provisional(db: Session, project_id: uuid.UUID) -> dt.date | None:
    row = db.query(ProjectLicensingData).filter(ProjectLicensingData.project_id == project_id).one_or_none()
    return row.provisional_certificate_date if row else None


def _invoiced(db: Session, project_ids: list[uuid.UUID]) -> set[tuple[uuid.UUID, str]]:
    if not project_ids:
        return set()
    return {
        (pid, milestone)
        for pid, milestone in db.query(ProjectPaymentMilestone.project_id, ProjectPaymentMilestone.milestone).filter(
            ProjectPaymentMilestone.project_id.in_(project_ids), ProjectPaymentMilestone.invoiced.is_(True)
        )
    }


def _entity(milestone: str) -> str:
    return f"payment_milestone:{milestone}"


def notify_billing_ready(db: Session, project: Project) -> int:
    """Notifica o Financeiro dos marcos que passaram a poder ser faturados.

    Idempotente: cada pessoa recebe no máximo uma notificação por obra e marco.
    Chamar depois de gravar a mudança (estado, certificado, criação), antes
    do commit. Devolve o número de notificações criadas."""
    if project.deleted_at is not None or not project.is_active:
        return 0
    db.flush()
    invoiced = _invoiced(db, [project.id])
    ready = billable_milestones(
        project,
        _provisional(db, project.id),
        optional=_optional(db, [project.id]).get(project.id, set()),
        delivered_on=delivery_dates(db, [project.id]).get(project.id),
    )
    pending = [m for m in ready if (project.id, m) not in invoiced]
    if not pending:
        return 0
    recipients = (
        db.query(User)
        .join(UserRole, UserRole.user_id == User.id)
        .join(Role, Role.id == UserRole.role_id)
        .filter(Role.code == FINANCE_ROLE, User.is_active.is_(True))
        .distinct()
        .all()
    )
    created = 0
    for user in recipients:
        ctx = load_auth_context(db, user)
        if not can_view_project_payments(ctx, project):
            continue
        already = {
            entity
            for (entity,) in db.query(Notification.related_entity_type).filter(
                Notification.user_id == user.id,
                Notification.kind == KIND_BILLING_READY,
                Notification.project_id == project.id,
            )
        }
        for milestone in pending:
            if _entity(milestone) in already:
                continue
            db.add(
                Notification(
                    user_id=user.id,
                    kind=KIND_BILLING_READY,
                    message=f"Pode faturar: {PAYMENT_MILESTONE_LABELS[milestone]} — {project.name}",
                    related_entity_type=_entity(milestone),
                    related_entity_id=project.id,
                    project_id=project.id,
                    is_read=False,
                )
            )
            created += 1
    return created


def notify_due_billing(db: Session) -> int:
    """Notifica marcos que passam a faturáveis só com o tempo («30 dias após
    entrega»). Idempotente; chamado ao abrir a Faturação ou as notificações e
    pelo comando `python -m app.cli.billing_notify` (diário)."""
    delivered = [s for s in LIFECYCLE_FLOW if _rank(s) >= DELIVERED]
    candidates = (
        db.query(Project)
        .join(ProjectPaymentTerms, ProjectPaymentTerms.project_id == Project.id)
        .filter(
            ProjectPaymentTerms.pos_entrega_pct > 0,
            Project.lifecycle_status.in_(delivered),
            Project.is_active.is_(True),
            Project.deleted_at.is_(None),
        )
        .all()
    )
    created = sum(notify_billing_ready(db, project) for project in candidates)
    if created:
        db.commit()
    return created


_SWEEP_EVERY = dt.timedelta(hours=1)
_last_sweep: dt.datetime | None = None


def maybe_notify_due_billing(db: Session) -> None:
    """`notify_due_billing` no máximo uma vez por hora (por processo): chamado
    quando alguém com faturação abre o sino, sem custo nos restantes pedidos."""
    global _last_sweep
    now = dt.datetime.now(dt.UTC)
    if _last_sweep is not None and now - _last_sweep < _SWEEP_EVERY:
        return
    _last_sweep = now
    try:
        notify_due_billing(db)
    except Exception:  # nunca falhar o pedido do sino por causa disto
        db.rollback()
        import logging

        logging.getLogger(__name__).exception("Falhou a verificação dos marcos de faturação por prazo.")


# ---------------------------------------------------------------- previsão


@dataclass
class ForecastItem:
    project_id: uuid.UUID
    project_name: str
    client_name: str | None
    pm_name: str | None
    lifecycle_status: str | None
    lifecycle_label: str | None
    milestone: str
    milestone_label: str
    # faturavel: já pode ser faturado; previsto: data esperada; sem_data.
    state: str
    date: dt.date | None
    # estado | criacao | inicio_obra | fim_obra | entrega | fim_obra_30d | estimativa
    date_source: str | None
    amount: Decimal | None


def milestone_split() -> dict[str, Decimal]:
    """% do preço de venda por marco (`PAYMENT_MILESTONE_SPLIT`); vazio = sem valores."""
    split: dict[str, Decimal] = {}
    for part in get_settings().payment_milestone_split.split(","):
        key, sep, value = part.partition("=")
        if sep and key.strip() in PAYMENT_MILESTONES:
            try:
                split[key.strip()] = Decimal(value.strip().replace(",", "."))
            except ArithmeticError:
                continue
    return split


def _expected(
    project: Project, milestone: str, provisional: dt.date | None, lag_days: int, delivered_on: dt.date | None = None
) -> tuple[dt.date | None, str | None]:
    """Data prevista de um marco ainda não faturável."""
    start, end = project.work_start_date, project.work_end_date
    if milestone == "pos_entrega":
        after = dt.timedelta(days=POST_DELIVERY_DAYS)
        if delivered_on is not None and _rank(project.lifecycle_status) >= DELIVERED:
            return delivered_on + after, "entrega"
        return (end + after, "fim_obra_30d") if end else (None, None)
    if milestone == "entrada_obra":
        return (start, "inicio_obra") if start else (None, None)
    if milestone == "fim_obra":
        return (end, "fim_obra") if end else (None, None)
    if milestone == "certificado_final":
        if provisional is not None:
            # Já há certificado provisório: fatura-se quando for entregue ao cliente.
            return (end, "fim_obra") if end else (None, None)
        if end:
            return end + dt.timedelta(days=lag_days), "estimativa"
    return None, None


def require_billing_forecast_access(ctx: AuthContext) -> None:
    """Exige a permissão necessária para consultar a previsão de faturação."""
    ctx.require(Perm.PAYMENT_VIEW)


def billing_forecast(db: Session, *, ctx: AuthContext) -> list[ForecastItem]:
    """Marcos por faturar das obras visíveis: os que já podem ser faturados e a previsão dos restantes."""
    require_billing_forecast_access(ctx)
    from app.services.projects import visible_projects_query

    projects = [
        p
        for p in visible_projects_query(db, ctx).options(joinedload(Project.pm)).filter(Project.is_active.is_(True))
        if can_view_project_payments(ctx, p)
    ]
    ids = [p.id for p in projects]
    invoiced = _invoiced(db, ids)
    provisional: dict[uuid.UUID, dt.date | None] = {}
    sales: dict[uuid.UUID, Decimal] = {}
    # % por marco do contrato de cada obra; sem elas, a % geral (se definida).
    project_terms: dict[uuid.UUID, dict[str, Decimal]] = {}
    for start in range(0, len(ids), 500):
        chunk = ids[start : start + 500]
        for row in db.query(ProjectLicensingData).filter(ProjectLicensingData.project_id.in_(chunk)):
            provisional[row.project_id] = row.provisional_certificate_date
        for sale in db.query(ProjectSalePrice).filter(ProjectSalePrice.project_id.in_(chunk)):
            sales[sale.project_id] = sale.amount
        for terms in db.query(ProjectPaymentTerms).filter(ProjectPaymentTerms.project_id.in_(chunk)):
            project_terms[terms.project_id] = {m: terms.percent_of(m) for m in PAYMENT_MILESTONES}
    split = milestone_split()
    lag = get_settings().billing_certificate_lag_days
    optional = _optional(db, ids)
    delivered = delivery_dates(db, ids)
    today = dt.date.today()

    items: list[ForecastItem] = []
    for project in projects:
        prov = provisional.get(project.id)
        extra = set(optional.get(project.id, set()))
        if project.id not in project_terms:
            # Sem % próprias: a % geral decide se há marcos opcionais.
            extra |= {m for m in OPTIONAL_PAYMENT_MILESTONES if split.get(m)}
        ready = set(billable_milestones(project, prov, optional=extra, delivered_on=delivered.get(project.id), today=today))
        for milestone in PAYMENT_MILESTONES:
            if (project.id, milestone) in invoiced:
                continue
            if milestone in OPTIONAL_PAYMENT_MILESTONES and milestone not in extra:
                continue
            if milestone in ready:
                state = "faturavel"
                if milestone == "adjudicacao":
                    date, source = (project.entered_at.date() if project.entered_at else None), "criacao"
                elif milestone == "pos_entrega" and project.id in delivered:
                    date, source = delivered[project.id] + dt.timedelta(days=POST_DELIVERY_DAYS), "entrega"
                else:
                    date, source = None, "estado"
            else:
                date, source = _expected(project, milestone, prov, lag, delivered.get(project.id))
                state = "previsto" if date else "sem_data"
            sale = sales.get(project.id)
            pct = project_terms.get(project.id, split).get(milestone)
            amount = (
                (sale * pct / 100).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
                if sale is not None and pct is not None
                else None
            )
            items.append(
                ForecastItem(
                    project_id=project.id,
                    project_name=project.name,
                    client_name=project.client_name,
                    pm_name=project.pm.display_name if project.pm else None,
                    lifecycle_status=project.lifecycle_status,
                    lifecycle_label=LIFECYCLE_STATUS_LABELS.get(project.lifecycle_status or ""),
                    milestone=milestone,
                    milestone_label=PAYMENT_MILESTONE_LABELS[milestone],
                    state=state,
                    date=date,
                    date_source=source,
                    amount=amount,
                )
            )
    order = {"faturavel": 0, "previsto": 1, "sem_data": 2}
    items.sort(key=lambda i: (order[i.state], i.date or dt.date.max, i.project_name.casefold(), PAYMENT_MILESTONES.index(i.milestone)))
    return items
