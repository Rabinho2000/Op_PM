"""Custos de uma obra: esperados por categoria do Financial, preço de venda e
custos reais (compras/faturas registadas ao longo da obra).

Ver: `cost.view` dentro do âmbito normal de projetos. Custo esperado, preço de
venda e Excel do Financial: `cost.edit_estimate`. Custos reais (à mão ou lidos
de PDFs de faturas/orçamentos): `cost.edit_real` (inclui o PM nas suas obras). Cada alteração fica no histórico
da obra como `cost.<categoria>` / `cost.sale_price` (só visível com `cost.view`).
"""
from __future__ import annotations

import datetime as dt
import hashlib
import uuid
from decimal import ROUND_HALF_UP, Decimal

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.audit.log import record_project_change
from app.models.people import Person
from app.models.project import Project
from app.models.project_costs import (
    COST_CATEGORIES,
    COST_CATEGORY_LABELS,
    ProjectActualCost,
    ProjectCostEstimate,
    ProjectPaymentTerms,
    ProjectSalePrice,
)
from app.models.project_payments import (
    OPTIONAL_PAYMENT_MILESTONES,
    PAYMENT_MILESTONE_LABELS,
    PAYMENT_MILESTONES,
    ProjectPaymentMilestone,
)
from app.schemas.project_costs import (
    ContractParcelRead,
    ContractTermsPreview,
    ActualCostDocumentPreview,
    ActualCostDocumentsImport,
    PaymentTermMilestoneRead,
    PaymentTermsRead,
    PaymentTermsUpdate,
    FinancialExcelCategoryPreview,
    FinancialExcelPreview,
    ProjectActualCostRead,
    ProjectActualCostWrite,
    ProjectCostCategoryRead,
    ProjectCostsRead,
    ProjectCostsUpdate,
)
from app.config import get_settings
from app.services.financial_excel import FinancialExcelData, parse_financial_excel
from app.services.contract_reader import read_contract
from app.services.invoice_reader import InvoiceReadError, read_invoice
from app.security.perm import Perm
from app.security.permissions import AuthContext, PermissionDenied, can_view_project, can_view_project_payments
from app.services.projects import visible_projects_query


class ProjectCostsNotFound(LookupError):
    """Obra apagada ou fora do âmbito de quem pede."""


class InvalidCostCategory(ValueError):
    """Categoria que não é uma das do Financial."""


class ActualCostNotFound(LookupError):
    """Custo real inexistente nesta obra."""


class DuplicateDocuments(ValueError):
    """Documentos (PDF) já registados nesta obra."""

    def __init__(self, file_names: list[str]):
        super().__init__(", ".join(file_names))
        self.file_names = file_names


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
        payment_terms=_payment_terms_read(db, ctx, project, sale_price),
    )


def _payment_terms_read(
    db: Session, ctx: AuthContext, project: Project, sale_price: Decimal | None
) -> PaymentTermsRead | None:
    terms = db.query(ProjectPaymentTerms).filter(ProjectPaymentTerms.project_id == project.id).one_or_none()
    if terms is None:
        return None
    states = (
        {row.milestone: row for row in db.query(ProjectPaymentMilestone).filter(ProjectPaymentMilestone.project_id == project.id)}
        if can_view_project_payments(ctx, project)
        else None
    )
    milestones = []
    for code in PAYMENT_MILESTONES:
        pct = terms.percent_of(code)
        state = states.get(code) if states is not None else None
        if code in OPTIONAL_PAYMENT_MILESTONES and not pct and not (state and (state.invoiced or state.received)):
            continue
        milestones.append(
            PaymentTermMilestoneRead(
                code=code,
                label=PAYMENT_MILESTONE_LABELS[code],
                pct=pct,
                amount=(sale_price * pct / 100).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP) if sale_price is not None else None,
                invoiced=(state.invoiced if state else False) if states is not None else None,
                received=(state.received if state else False) if states is not None else None,
            )
        )
    person = db.get(Person, terms.updated_by_person_id) if terms.updated_by_person_id else None
    return PaymentTermsRead(
        milestones=milestones,
        total_pct=sum((m.pct for m in milestones), Decimal("0")),
        source=terms.source,
        file_name=terms.file_name,
        updated_at=terms.updated_at,
        updated_by=person.display_name if person else None,
    )


def update_payment_terms(
    db: Session,
    *,
    ctx: AuthContext,
    project_id: uuid.UUID,
    body: PaymentTermsUpdate,
    source: str = "manual",
    file_name: str = "",
) -> ProjectCostsRead:
    project = _editable_project(db, ctx, project_id)
    terms = db.query(ProjectPaymentTerms).filter(ProjectPaymentTerms.project_id == project.id).one_or_none()
    before = None
    if terms is None:
        terms = ProjectPaymentTerms(project_id=project.id)
        db.add(terms)
    else:
        before = " / ".join(f"{terms.percent_of(code)}" for code in PAYMENT_MILESTONES)
    for code in PAYMENT_MILESTONES:
        setattr(terms, f"{code}_pct", getattr(body, f"{code}_pct"))
    source = body.source if body.source != "manual" else source
    file_name = body.file_name.strip() or file_name
    terms.source = source
    terms.file_name = file_name
    terms.updated_by_person_id = ctx.person_id
    after = " / ".join(f"{getattr(body, f'{code}_pct')}" for code in PAYMENT_MILESTONES)
    if before != after:
        record_project_change(
            db,
            project_id=project.id,
            field_name="cost.payment_terms",
            old_value=before,
            new_value=after,
            source="ui",
            changed_by_person_id=ctx.person_id,
            note=f"Contrato: {file_name}"[:500] if file_name else "",
        )
    if body.sale_price is not None:
        current = db.query(ProjectSalePrice).filter(ProjectSalePrice.project_id == project.id).one_or_none()
        if current is None or current.amount != body.sale_price:
            _apply(
                db, ctx, project, categories={}, sale_price=body.sale_price, set_sale_price=True,
                source="manual", audit_source="ui", note=f"Contrato: {file_name}"[:500] if file_name else "",
            )
    db.commit()
    return _read(db, ctx, project)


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
        supplier_nif=row.supplier_nif,
        gross_amount=row.gross_amount,
        vat_amount=row.vat_amount,
        share_pct=row.share_pct,
        file_name=row.file_name,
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


# ---------------------------------------------------------------- documentos (PDF)

MAX_DOCUMENTS = 20


def _own_vat_numbers() -> set[str]:
    raw = get_settings().company_vat_numbers
    return {part.strip().upper().removeprefix("PT") for part in raw.split(",") if part.strip()}


def _suggest_category(db: Session, supplier_nif: str | None, supplier: str | None) -> str | None:
    """Categoria do último custo real deste fornecedor (por NIF, senão pelo nome)."""
    query = db.query(ProjectActualCost.category)
    if supplier_nif:
        query = query.filter(ProjectActualCost.supplier_nif == supplier_nif)
    elif supplier:
        query = query.filter(func.lower(ProjectActualCost.supplier) == supplier.lower())
    else:
        return None
    row = query.order_by(ProjectActualCost.created_at.desc()).first()
    return row[0] if row else None


def _known_supplier(db: Session, supplier_nif: str | None) -> str | None:
    if not supplier_nif:
        return None
    row = (
        db.query(ProjectActualCost.supplier)
        .filter(ProjectActualCost.supplier_nif == supplier_nif, ProjectActualCost.supplier != "")
        .order_by(ProjectActualCost.created_at.desc())
        .first()
    )
    return row[0] if row else None


def preview_actual_cost_documents(
    db: Session, *, ctx: AuthContext, project_id: uuid.UUID, files: list[tuple[str, bytes]]
) -> list[ActualCostDocumentPreview]:
    """Lê os PDFs sem gravar nada."""
    project = _actual_editable_project(db, ctx, project_id)
    existing = {
        ref
        for (ref,) in db.query(ProjectActualCost.source_reference).filter(
            ProjectActualCost.project_id == project.id, ProjectActualCost.source_reference.isnot(None)
        )
    }
    own = _own_vat_numbers()
    previews: list[ActualCostDocumentPreview] = []
    for file_name, content in files:
        reference = "sha256:" + hashlib.sha256(content).hexdigest()
        try:
            data = read_invoice(content, own_nifs=own)
        except InvoiceReadError as exc:
            previews.append(
                ActualCostDocumentPreview(
                    file_name=file_name, reference=reference, duplicate=reference in existing, status="erro",
                    messages=[str(exc)], kind=None, document_date=None, document_number=None, supplier=None,
                    supplier_nif=None, total=None, vat=None, net=None, total_label=None, vat_excluded=False,
                    suggested_category=None,
                )
            )
            continue
        # O nome já registado para este NIF ganha ao lido (o leitor pode falhar o nome).
        supplier = _known_supplier(db, data.supplier_nif) or data.supplier_name
        messages = list(data.notes)
        if reference in existing:
            messages.insert(0, "Este documento já está registado nesta obra.")
        previews.append(
            ActualCostDocumentPreview(
                file_name=file_name,
                reference=reference,
                duplicate=reference in existing,
                status=data.status,
                messages=messages,
                kind=data.kind,
                document_date=data.document_date,
                document_number=data.document_number,
                supplier=supplier,
                supplier_nif=data.supplier_nif,
                total=data.total,
                vat=data.vat,
                net=data.net,
                total_label=data.total_label,
                vat_excluded=data.vat_excluded,
                suggested_category=_suggest_category(db, data.supplier_nif, supplier),
            )
        )
    return previews


def import_actual_cost_documents(
    db: Session, *, ctx: AuthContext, project_id: uuid.UUID, body: ActualCostDocumentsImport
) -> ProjectCostsRead:
    project = _actual_editable_project(db, ctx, project_id)
    references = [item.reference for item in body.items]
    duplicated_in_request = {ref for ref in references if references.count(ref) > 1}
    existing = {
        ref
        for (ref,) in db.query(ProjectActualCost.source_reference).filter(
            ProjectActualCost.project_id == project.id, ProjectActualCost.source_reference.in_(references)
        )
    }
    clashes = [item.file_name or item.reference for item in body.items if item.reference in existing | duplicated_in_request]
    if clashes:
        raise DuplicateDocuments(sorted(set(clashes)))
    for item in body.items:
        if item.category not in COST_CATEGORIES:
            raise InvalidCostCategory(item.category)
        amount = (item.net * item.share_pct / 100).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        if amount == 0:
            raise ValueError("O valor a contar não pode ser zero.")
        row = ProjectActualCost(
            project_id=project.id,
            category=item.category,
            amount=amount,
            document_date=item.document_date,
            supplier=item.supplier,
            supplier_nif=item.supplier_nif.upper().replace(" ", ""),
            document_number=item.document_number,
            description=item.description,
            gross_amount=item.total,
            vat_amount=item.vat,
            share_pct=item.share_pct,
            file_name=item.file_name,
            source="documento",
            source_reference=item.reference,
            created_by_person_id=ctx.person_id,
            updated_by_person_id=ctx.person_id,
        )
        db.add(row)
        db.flush()
        _record_actual_change(db, ctx, project, None, _actual_summary(row))
    db.commit()
    return _read(db, ctx, project)


def preview_contract_terms(
    db: Session, *, ctx: AuthContext, project_id: uuid.UUID, file_name: str, content: bytes
) -> ContractTermsPreview:
    """Lê o contrato (PDF) e devolve preço e % por marco, sem gravar."""
    project = _editable_project(db, ctx, project_id)
    data = read_contract(content)
    sale = db.query(ProjectSalePrice).filter(ProjectSalePrice.project_id == project.id).one_or_none()
    return ContractTermsPreview(
        file_name=file_name,
        status=data.status,
        price=data.price,
        current_sale_price=sale.amount if sale is not None else None,
        milestones=data.milestones,
        parcels=[
            ContractParcelRead(
                letter=p.letter,
                pct=p.pct,
                text=p.text,
                milestone=p.milestone,
                milestone_label=PAYMENT_MILESTONE_LABELS.get(p.milestone or ""),
            )
            for p in data.parcels
        ],
        messages=data.messages,
    )
