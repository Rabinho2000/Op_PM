"""Custos de uma obra: esperados por categoria do Financial, preço de venda e
custos reais (compras/faturas registadas ao longo da obra).

Ver: `cost.view` dentro do âmbito normal de projetos. Editar: `cost.edit_estimate`
(operações) ou `cost.edit_real` (financeiro). Cada alteração fica no histórico
da obra como `cost.<categoria>` / `cost.sale_price` (só visível com `cost.view`).
"""
from __future__ import annotations

import datetime as dt
import uuid
from decimal import ROUND_HALF_UP, Decimal

from sqlalchemy.orm import Session

from app.audit.log import record_project_change
from app.models.people import Person
from app.models.project import Project
from app.models.project_costs import (
    COST_CATEGORIES,
    COST_CATEGORY_LABELS,
    ProjectActualCost,
    ProjectCostEstimate,
    ProjectSalePrice,
)
from app.schemas.project_costs import (
    FinancialExcelCategoryPreview,
    FinancialExcelPreview,
    ProjectActualCostRead,
    ProjectActualCostWrite,
    ProjectCostCategoryRead,
    ProjectCostsRead,
    ProjectCostsUpdate,
)
from app.services.financial_excel import FinancialExcelData, parse_financial_excel
from app.security.perm import Perm
from app.security.permissions import AuthContext, PermissionDenied, can_view_project
from app.services.projects import visible_projects_query


class ProjectCostsNotFound(LookupError):
    """Obra apagada ou fora do âmbito de quem pede."""


class InvalidCostCategory(ValueError):
    """Categoria que não é uma das do Financial."""


class ActualCostNotFound(LookupError):
    """Custo real inexistente nesta obra."""


def can_view_project_costs(ctx: AuthContext, project: Project) -> bool:
    return ctx.has_permission(Perm.COST_VIEW) and can_view_project(ctx, project)


def can_edit_project_costs(ctx: AuthContext, project: Project) -> bool:
    """Custo esperado, preço de venda e importação do Excel do Financial."""
    return (
        ctx.has_permission(Perm.COST_VIEW)
        and ctx.has_permission(Perm.COST_EDIT_ESTIMATE)
        and can_view_project(ctx, project)
    )


def can_record_actual_costs(ctx: AuthContext, project: Project) -> bool:
    """Custos reais (compras/faturas): também o PM, nas suas obras."""
    return (
        ctx.has_permission(Perm.COST_VIEW)
        and ctx.has_permission(Perm.COST_EDIT_REAL)
        and can_view_project(ctx, project)
    )


def _visible_project(db: Session, ctx: AuthContext, project_id: uuid.UUID) -> Project:
    project = visible_projects_query(db, ctx).filter(Project.id == project_id).one_or_none()
    if project is None or not can_view_project(ctx, project):
        raise ProjectCostsNotFound
    return project


def _money(value: Decimal | None) -> str | None:
    return None if value is None else f"{value.quantize(Decimal('0.01'))}"


def _read(db: Session, ctx: AuthContext, project: Project) -> ProjectCostsRead:
    rows = {row.category: row for row in db.query(ProjectCostEstimate).filter(ProjectCostEstimate.project_id == project.id)}
    sale = db.query(ProjectSalePrice).filter(ProjectSalePrice.project_id == project.id).one_or_none()

    amounts = [row.amount for row in rows.values()]
    total = sum(amounts, Decimal("0")) if amounts else None
    sale_price = sale.amount if sale is not None else None
    margin = sale_price - total if sale_price is not None and total is not None else None
    margin_pct = (
        (margin / sale_price * 100).quantize(Decimal("0.1"), rounding=ROUND_HALF_UP)
        if margin is not None and sale_price
        else None
    )

    # Última alteração (categoria ou preço), para mostrar "atualizado por".
    stamped: list[tuple[dt.datetime, uuid.UUID | None]] = [
        (row.updated_at, row.updated_by_person_id) for row in rows.values()
    ]
    if sale is not None:
        stamped.append((sale.updated_at, sale.updated_by_person_id))
    updated_at, updated_by_id = max(stamped, key=lambda item: item[0]) if stamped else (None, None)
    person = db.get(Person, updated_by_id) if updated_by_id else None

    actual_rows = (
        db.query(ProjectActualCost)
        .filter(ProjectActualCost.project_id == project.id)
        .order_by(ProjectActualCost.document_date.desc().nulls_last(), ProjectActualCost.created_at.desc())
        .all()
    )
    actual_by_category: dict[str, Decimal] = {}
    for actual in actual_rows:
        actual_by_category[actual.category] = actual_by_category.get(actual.category, Decimal("0")) + actual.amount

    return ProjectCostsRead(
        categories=[
            ProjectCostCategoryRead(
                code=code,
                label=COST_CATEGORY_LABELS[code],
                amount=rows[code].amount if code in rows else None,
                source=rows[code].source if code in rows else None,
                actual_amount=actual_by_category.get(code),
            )
            for code in COST_CATEGORIES
        ],
        expected_cost_total=total,
        sale_price=sale_price,
        sale_price_source=sale.source if sale is not None else None,
        expected_margin=margin,
        expected_margin_pct=margin_pct,
        updated_at=updated_at,
        updated_by=person.display_name if person else None,
        can_edit=can_edit_project_costs(ctx, project),
        can_edit_actual=can_record_actual_costs(ctx, project),
        actual_costs=[_actual_read(actual) for actual in actual_rows],
        actual_cost_total=sum(actual_by_category.values(), Decimal("0")) if actual_rows else None,
    )


def _actual_read(row: ProjectActualCost) -> ProjectActualCostRead:
    return ProjectActualCostRead(
        id=row.id,
        category=row.category,
        category_label=COST_CATEGORY_LABELS[row.category],
        amount=row.amount,
        document_date=row.document_date,
        supplier=row.supplier,
        document_number=row.document_number,
        description=row.description,
        source=row.source,
        created_by=row.created_by_person.display_name if row.created_by_person else None,
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


def _actual_summary(row: ProjectActualCost | None) -> str | None:
    """Texto curto para o histórico da obra."""
    if row is None:
        return None
    parts = [f"{row.category} {_money(row.amount)}"]
    if row.supplier:
        parts.append(row.supplier)
    if row.document_number:
        parts.append(row.document_number)
    if row.document_date:
        parts.append(row.document_date.isoformat())
    return " · ".join(parts)


def get_project_costs(db: Session, *, ctx: AuthContext, project_id: uuid.UUID) -> ProjectCostsRead:
    ctx.require(Perm.COST_VIEW)
    project = _visible_project(db, ctx, project_id)
    return _read(db, ctx, project)


def update_project_costs(
    db: Session, *, ctx: AuthContext, project_id: uuid.UUID, body: ProjectCostsUpdate
) -> ProjectCostsRead:
    project = _editable_project(db, ctx, project_id)
    unknown = sorted(set(body.categories) - set(COST_CATEGORIES))
    if unknown:
        raise InvalidCostCategory(", ".join(unknown))

    _apply(
        db,
        ctx,
        project,
        categories=body.categories,
        sale_price=body.sale_price,
        set_sale_price="sale_price" in body.model_fields_set,
        source="manual",
        audit_source="ui",
        note="",
    )
    db.commit()
    return _read(db, ctx, project)


def _apply(
    db: Session,
    ctx: AuthContext,
    project: Project,
    *,
    categories: dict[str, Decimal | None],
    sale_price: Decimal | None,
    set_sale_price: bool,
    source: str,
    audit_source: str,
    note: str,
) -> None:
    def audit(field: str, old: Decimal | None, new: Decimal | None) -> None:
        if _money(old) != _money(new):
            record_project_change(
                db,
                project_id=project.id,
                field_name=field,
                old_value=_money(old),
                new_value=_money(new),
                source=audit_source,
                changed_by_person_id=ctx.person_id,
                note=note,
            )

    existing = {row.category: row for row in db.query(ProjectCostEstimate).filter(ProjectCostEstimate.project_id == project.id)}
    for code, amount in categories.items():
        row = existing.get(code)
        old = row.amount if row is not None else None
        if amount is None:
            if row is not None:
                db.delete(row)
        elif row is None:
            db.add(ProjectCostEstimate(project_id=project.id, category=code, amount=amount, source=source, updated_by_person_id=ctx.person_id))
        elif row.amount != amount or row.source != source:
            row.amount = amount
            row.source = source
            row.updated_by_person_id = ctx.person_id
        audit(f"cost.{code}", old, amount)

    if set_sale_price:
        sale = db.query(ProjectSalePrice).filter(ProjectSalePrice.project_id == project.id).one_or_none()
        old_sale = sale.amount if sale is not None else None
        if sale_price is None:
            if sale is not None:
                db.delete(sale)
        elif sale is None:
            db.add(ProjectSalePrice(project_id=project.id, amount=sale_price, source=source, updated_by_person_id=ctx.person_id))
        elif sale.amount != sale_price or sale.source != source:
            sale.amount = sale_price
            sale.source = source
            sale.updated_by_person_id = ctx.person_id
        audit("cost.sale_price", old_sale, sale_price)


def _editable_project(db: Session, ctx: AuthContext, project_id: uuid.UUID) -> Project:
    ctx.require(Perm.COST_VIEW)
    project = _visible_project(db, ctx, project_id)
    if not can_edit_project_costs(ctx, project):
        raise PermissionDenied(Perm.COST_EDIT_ESTIMATE)
    return project


def _actual_editable_project(db: Session, ctx: AuthContext, project_id: uuid.UUID) -> Project:
    ctx.require(Perm.COST_VIEW)
    project = _visible_project(db, ctx, project_id)
    if not can_record_actual_costs(ctx, project):
        raise PermissionDenied(Perm.COST_EDIT_REAL)
    return project


def preview_financial_excel(
    db: Session, *, ctx: AuthContext, project_id: uuid.UUID, content: bytes, file_name: str
) -> FinancialExcelPreview:
    """Lê o Excel sem gravar nada (FinancialExcelError se não der)."""
    project = _editable_project(db, ctx, project_id)
    data = parse_financial_excel(content)
    current = _read(db, ctx, project)
    current_by_code = {c.code: c.amount for c in current.categories}
    return FinancialExcelPreview(
        file_name=file_name,
        client_name=data.client_name,
        categories=[
            FinancialExcelCategoryPreview(
                code=code,
                label=COST_CATEGORY_LABELS[code],
                amount=data.categories.get(code),
                current=current_by_code.get(code),
            )
            for code in COST_CATEGORIES
        ],
        expected_cost_total=data.expected_cost_total,
        file_total=data.file_total,
        sale_price=data.sale_price,
        current_sale_price=current.sale_price,
        warnings=data.warnings,
    )


def import_financial_excel(
    db: Session, *, ctx: AuthContext, project_id: uuid.UUID, content: bytes, file_name: str
) -> ProjectCostsRead:
    """Grava os custos e o preço de venda do Excel. Categorias ou preço que não
    estejam no ficheiro ficam como estão."""
    project = _editable_project(db, ctx, project_id)
    data: FinancialExcelData = parse_financial_excel(content)
    _apply(
        db,
        ctx,
        project,
        categories=dict(data.categories),
        sale_price=data.sale_price,
        set_sale_price=data.sale_price is not None,
        source="financial",
        audit_source="financial_excel",
        note=f"Excel do Financial: {file_name}"[:500],
    )
    db.commit()
    return _read(db, ctx, project)


def _record_actual_change(db: Session, ctx: AuthContext, project: Project, old: str | None, new: str | None) -> None:
    if old != new:
        record_project_change(
            db,
            project_id=project.id,
            field_name="cost.actual",
            old_value=old,
            new_value=new,
            source="ui",
            changed_by_person_id=ctx.person_id,
        )


def _check_category(body: ProjectActualCostWrite) -> None:
    if body.category not in COST_CATEGORIES:
        raise InvalidCostCategory(body.category)


def create_actual_cost(
    db: Session, *, ctx: AuthContext, project_id: uuid.UUID, body: ProjectActualCostWrite
) -> ProjectCostsRead:
    project = _actual_editable_project(db, ctx, project_id)
    _check_category(body)
    row = ProjectActualCost(
        project_id=project.id,
        **body.model_dump(),
        source="manual",
        created_by_person_id=ctx.person_id,
        updated_by_person_id=ctx.person_id,
    )
    db.add(row)
    db.flush()
    _record_actual_change(db, ctx, project, None, _actual_summary(row))
    db.commit()
    return _read(db, ctx, project)


def _actual_row(db: Session, project: Project, cost_id: uuid.UUID) -> ProjectActualCost:
    row = db.get(ProjectActualCost, cost_id)
    if row is None or row.project_id != project.id:
        raise ActualCostNotFound
    return row


def update_actual_cost(
    db: Session, *, ctx: AuthContext, project_id: uuid.UUID, cost_id: uuid.UUID, body: ProjectActualCostWrite
) -> ProjectCostsRead:
    project = _actual_editable_project(db, ctx, project_id)
    _check_category(body)
    row = _actual_row(db, project, cost_id)
    before = _actual_summary(row)
    for field_name, value in body.model_dump().items():
        setattr(row, field_name, value)
    row.updated_by_person_id = ctx.person_id
    _record_actual_change(db, ctx, project, before, _actual_summary(row))
    db.commit()
    return _read(db, ctx, project)


def delete_actual_cost(
    db: Session, *, ctx: AuthContext, project_id: uuid.UUID, cost_id: uuid.UUID
) -> ProjectCostsRead:
    project = _actual_editable_project(db, ctx, project_id)
    row = _actual_row(db, project, cost_id)
    _record_actual_change(db, ctx, project, _actual_summary(row), None)
    db.delete(row)
    db.commit()
    return _read(db, ctx, project)
