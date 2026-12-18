"""Read and record project payment milestones (invoice issued, payment received).

Invariant: a received milestone is always invoiced. Marking `received` also
marks `invoiced`; clearing `invoiced` also clears `received`.
"""
from __future__ import annotations

import datetime as dt
import uuid
from collections.abc import Sequence
from dataclasses import dataclass, field, replace

from sqlalchemy import and_, case, func, or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.audit.log import record_project_change
from app.models.project import Project
from app.models.project_costs import ProjectPaymentTerms
from app.models.project_payments import (
    BASE_PAYMENT_MILESTONES,
    OPTIONAL_PAYMENT_MILESTONES,
    PAYMENT_MILESTONES,
    PAYMENT_MILESTONE_LABELS,
    ProjectPaymentMilestone,
)
from app.schemas.project_payments import ProjectPaymentMilestoneRead
from app.security.permissions import (
    AuthContext,
    PermissionDenied,
    can_edit_list_project_payments,
    can_view_project,
    can_view_project_payments,
)
from app.services.projects import visible_projects_query
from app.security.perm import Perm


class ProjectPaymentsNotFound(LookupError):
    """The project is deleted or outside the caller's project scope."""


class InvalidPaymentMilestone(ValueError):
    """The path milestone is not one of the stable payment codes."""


@dataclass(frozen=True)
class PaymentSummary:
    """Per-milestone flags of one project, for list/detail DTOs."""

    received: dict[str, bool]
    invoiced: dict[str, bool]
    # Marcos que esta obra tem (os opcionais só com % no contrato ou já usados).
    milestones: list[str] = field(default_factory=lambda: list(BASE_PAYMENT_MILESTONES))


def empty_payment_summary() -> PaymentSummary:
    return PaymentSummary(
        received={code: False for code in PAYMENT_MILESTONES},
        invoiced={code: False for code in PAYMENT_MILESTONES},
    )


def optional_milestones_by_project(
    db: Session, project_ids: Sequence[uuid.UUID], *, include_states: bool = True
) -> dict[uuid.UUID, set[str]]:
    """Marcos opcionais de cada obra: com % > 0 no contrato ou com fatura/pagamento já marcado."""
    result: dict[uuid.UUID, set[str]] = {}
    ids = list(project_ids)
    for start in range(0, len(ids), 500):
        chunk = ids[start : start + 500]
        for terms in db.query(ProjectPaymentTerms).filter(ProjectPaymentTerms.project_id.in_(chunk)):
            for code in OPTIONAL_PAYMENT_MILESTONES:
                if terms.percent_of(code) > 0:
                    result.setdefault(terms.project_id, set()).add(code)
        if not include_states:
            continue
        for project_id, code in db.query(ProjectPaymentMilestone.project_id, ProjectPaymentMilestone.milestone).filter(
            ProjectPaymentMilestone.project_id.in_(chunk),
            ProjectPaymentMilestone.milestone.in_(sorted(OPTIONAL_PAYMENT_MILESTONES)),
            or_(ProjectPaymentMilestone.invoiced.is_(True), ProjectPaymentMilestone.received.is_(True)),
        ):
            result.setdefault(project_id, set()).add(code)
    return result


def milestones_with(optional: set[str]) -> list[str]:
    return [code for code in PAYMENT_MILESTONES if code not in OPTIONAL_PAYMENT_MILESTONES or code in optional]


def _read(row: ProjectPaymentMilestone | None, milestone: str) -> ProjectPaymentMilestoneRead:
    return ProjectPaymentMilestoneRead(
        milestone=milestone,
        label=PAYMENT_MILESTONE_LABELS[milestone],
        invoiced=bool(row.invoiced) if row is not None else False,
        invoiced_at=row.invoiced_at if row is not None else None,
        invoiced_by=row.invoiced_by_person.display_name if row is not None and row.invoiced_by_person else None,
        received=bool(row.received) if row is not None else False,
        marked_at=row.marked_at if row is not None else None,
        marked_by=row.marked_by_person.display_name if row is not None and row.marked_by_person else None,
    )


def _visible_project(db: Session, ctx: AuthContext, project_id: uuid.UUID) -> Project:
    project = visible_projects_query(db, ctx).filter(Project.id == project_id).one_or_none()
    if project is None and ctx.has_permission(Perm.PAYMENT_EDIT_ALL_PM):
        project = (
            db.query(Project)
            .filter(Project.id == project_id)
            .one_or_none()
        )
    if project is None or project.deleted_at is not None or not can_view_project_payments(ctx, project):
        raise ProjectPaymentsNotFound
    return project


def get_project_payment_milestones(
    db: Session, *, ctx: AuthContext, project_id: uuid.UUID
) -> list[ProjectPaymentMilestoneRead]:
    if not (ctx.has_permission(Perm.PAYMENT_VIEW) or ctx.has_permission(Perm.PAYMENT_EDIT_ALL_PM)):
        ctx.require(Perm.PAYMENT_VIEW)
    project = _visible_project(db, ctx, project_id)
    if not can_view_project_payments(ctx, project):
        raise PermissionDenied(Perm.PAYMENT_VIEW)
    rows = (
        db.query(ProjectPaymentMilestone)
        .filter(ProjectPaymentMilestone.project_id == project.id)
        .all()
    )
    by_code = {row.milestone: row for row in rows}
    codes = milestones_with(optional_milestones_by_project(db, [project.id]).get(project.id, set()))
    return [_read(by_code.get(code), code) for code in codes]


def payment_summaries_by_project(
    db: Session,
    *,
    ctx: AuthContext,
    projects: Sequence[Project],
) -> dict[uuid.UUID, PaymentSummary]:
    """Return one aggregate query for every project in a visible page."""
    if not (ctx.has_permission(Perm.PAYMENT_VIEW) or ctx.has_permission(Perm.PAYMENT_EDIT_ALL_PM)):
        ctx.require(Perm.PAYMENT_VIEW)
    visible = [project for project in projects if can_view_project_payments(ctx, project)]
    if not visible:
        return {}

    def flag(code: str, column, label: str):
        return func.max(
            case((and_(ProjectPaymentMilestone.milestone == code, column.is_(True)), 1), else_=0)
        ).label(label)

    project_ids = [project.id for project in visible]
    aggregate_columns = [
        column
        for code in PAYMENT_MILESTONES
        for column in (
            flag(code, ProjectPaymentMilestone.received, f"r_{code}"),
            flag(code, ProjectPaymentMilestone.invoiced, f"i_{code}"),
        )
    ]
    rows = (
        db.query(ProjectPaymentMilestone.project_id, *aggregate_columns)
        .filter(ProjectPaymentMilestone.project_id.in_(project_ids))
        .group_by(ProjectPaymentMilestone.project_id)
        .all()
    )
    result = {project_id: empty_payment_summary() for project_id in project_ids}
    # % do contrato; os estados já marcados vêm da agregação abaixo (uma só consulta).
    optional = optional_milestones_by_project(db, project_ids, include_states=False)
    for row in rows:
        summary = result[row.project_id]
        for code in PAYMENT_MILESTONES:
            summary.received[code] = bool(getattr(row, f"r_{code}"))
            summary.invoiced[code] = bool(getattr(row, f"i_{code}"))
            if code in OPTIONAL_PAYMENT_MILESTONES and (summary.received[code] or summary.invoiced[code]):
                optional.setdefault(row.project_id, set()).add(code)
    for project_id, codes in optional.items():
        result[project_id] = replace(result[project_id], milestones=milestones_with(codes))
    return result


def _target_state(
    previous_invoiced: bool, previous_received: bool, *, invoiced: bool | None, received: bool | None
) -> tuple[bool, bool]:
    new_invoiced = previous_invoiced if invoiced is None else invoiced
    new_received = previous_received if received is None else received
    if invoiced is False:
        new_received = False
    if new_received:
        new_invoiced = True
    return new_invoiced, new_received


def set_project_payment_milestone(
    db: Session,
    *,
    ctx: AuthContext,
    project_id: uuid.UUID,
    milestone: str,
    received: bool | None = None,
    invoiced: bool | None = None,
) -> ProjectPaymentMilestoneRead:
    # Lock the project row so all milestone updates for it are serialized on
    # databases that support row locks. SQLite treats FOR UPDATE as a no-op;
    # the unique constraint below remains the final guard there.
    # Scope and permissions are checked before taking the lock, so callers
    # outside the project scope can never block authorised writers.
    visible_project = visible_projects_query(db, ctx).filter(Project.id == project_id).one_or_none()
    if visible_project is None and ctx.has_permission(Perm.PAYMENT_EDIT_ALL_PM):
        visible_project = db.query(Project).filter(Project.id == project_id).one_or_none()
    if visible_project is None:
        raise ProjectPaymentsNotFound
    if visible_project.deleted_at is not None:
        raise ProjectPaymentsNotFound
    if not can_view_project_payments(ctx, visible_project):
        raise PermissionDenied(Perm.PAYMENT_VIEW)
    if not can_edit_list_project_payments(ctx, visible_project):
        raise PermissionDenied(Perm.PAYMENT_EDIT)
    # Check scope and capability before locking so out-of-scope callers can
    # never block an authorised payment writer.
    project = (
        db.query(Project)
        .filter(Project.id == project_id, Project.deleted_at.is_(None))
        .with_for_update()
        .one_or_none()
    )
    if project is None:
        raise ProjectPaymentsNotFound
    if not can_view_project(ctx, project) and not ctx.has_permission(Perm.PAYMENT_EDIT_ALL_PM):
        raise ProjectPaymentsNotFound
    if not can_view_project_payments(ctx, project):
        raise PermissionDenied(Perm.PAYMENT_VIEW)
    if not can_edit_list_project_payments(ctx, project):
        raise PermissionDenied(Perm.PAYMENT_EDIT)
    if milestone not in PAYMENT_MILESTONES:
        raise InvalidPaymentMilestone(milestone)
    if received is None and invoiced is None:
        raise ValueError("Nothing to change: pass invoiced and/or received.")

    row = (
        db.query(ProjectPaymentMilestone)
        .filter(
            ProjectPaymentMilestone.project_id == project.id,
            ProjectPaymentMilestone.milestone == milestone,
        )
        .populate_existing()
        .one_or_none()
    )
    prev_invoiced = bool(row.invoiced) if row is not None else False
    prev_received = bool(row.received) if row is not None else False
    new_invoiced, new_received = _target_state(prev_invoiced, prev_received, invoiced=invoiced, received=received)
    if (new_invoiced, new_received) == (prev_invoiced, prev_received):
        return _read(row, milestone)

    creating = row is None
    now = dt.datetime.now(dt.timezone.utc)
    if row is None:
        row = ProjectPaymentMilestone(project_id=project.id, milestone=milestone, received=False, invoiced=False)
        db.add(row)
    if new_invoiced != prev_invoiced:
        row.invoiced = new_invoiced
        row.invoiced_at = now
        row.invoiced_by_person_id = ctx.person_id
    if new_received != prev_received:
        row.received = new_received
        row.marked_at = now
        row.marked_by_person_id = ctx.person_id

    label = PAYMENT_MILESTONE_LABELS[milestone]
    if new_invoiced != prev_invoiced:
        record_project_change(
            db,
            project_id=project.id,
            field_name=f"payment.{milestone}.invoiced",
            old_value="true" if prev_invoiced else "false",
            new_value="true" if new_invoiced else "false",
            source="ui",
            changed_by_person_id=ctx.person_id,
            note=f"{label}: fatura emitida",
        )
    if new_received != prev_received:
        record_project_change(
            db,
            project_id=project.id,
            field_name=f"payment.{milestone}",
            old_value="true" if prev_received else "false",
            new_value="true" if new_received else "false",
            source="ui",
            changed_by_person_id=ctx.person_id,
            note=label,
        )
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        if creating:
            # Another request may have inserted the same (project, milestone)
            # after our read. Return its result when it already satisfies this
            # request; otherwise retry as an update.
            current = (
                db.query(ProjectPaymentMilestone)
                .filter(
                    ProjectPaymentMilestone.project_id == project.id,
                    ProjectPaymentMilestone.milestone == milestone,
                )
                .populate_existing()
                .one_or_none()
            )
            if current is not None:
                current_state = (bool(current.invoiced), bool(current.received))
                if _target_state(*current_state, invoiced=invoiced, received=received) == current_state:
                    return _read(current, milestone)
                return set_project_payment_milestone(
                    db,
                    ctx=ctx,
                    project_id=project_id,
                    milestone=milestone,
                    received=received,
                    invoiced=invoiced,
                )
        raise
    db.refresh(row)
    return _read(row, milestone)
