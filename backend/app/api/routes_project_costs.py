"""API dos custos esperados (categorias do Financial) e preço de venda de uma obra."""
from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from sqlalchemy.orm import Session

from app.db import get_db
from app.schemas.project_costs import (
    ActualCostDocumentPreview,
    ActualCostDocumentsImport,
    ContractTermsPreview,
    FinancialExcelPreview,
    PaymentTermsUpdate,
    ProjectActualCostWrite,
    ProjectCostsRead,
    ProjectCostsUpdate,
)
from app.security.current_user import get_auth_context
from app.security.guards import permission_denied_message
from app.security.permissions import AuthContext
from app.services.invoice_reader import MAX_PDF_BYTES, InvoiceReadError
from app.services.financial_excel import MAX_UPLOAD_BYTES, FinancialExcelError
from app.services.project_costs import (
    MAX_DOCUMENTS,
    DuplicateDocuments,
    import_actual_cost_documents,
    preview_actual_cost_documents,
    preview_contract_terms,
    update_payment_terms,
    ActualCostNotFound,
    InvalidCostCategory,
    create_actual_cost,
    delete_actual_cost,
    update_actual_cost,
    import_financial_excel,
    preview_financial_excel,
    ProjectCostsNotFound,
    get_project_costs,
    update_project_costs,
)

router = APIRouter(prefix="/api/projects", tags=["project-costs"])

NOT_FOUND = "Projeto não encontrado ou sem permissão para o ver."


@router.get(
    "/{project_id}/costs",
    response_model=ProjectCostsRead,
    dependencies=[Depends(permission_denied_message("Sem permissão para ver os custos deste projeto."))],
)
def get_project_costs_endpoint(
    project_id: uuid.UUID,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> ProjectCostsRead:
    try:
        return get_project_costs(db, ctx=ctx, project_id=project_id)
    except ProjectCostsNotFound as exc:
        raise HTTPException(status_code=404, detail=NOT_FOUND) from exc


@router.put(
    "/{project_id}/costs",
    response_model=ProjectCostsRead,
    dependencies=[Depends(permission_denied_message("Sem permissão para editar os custos deste projeto."))],
)
def update_project_costs_endpoint(
    project_id: uuid.UUID,
    body: ProjectCostsUpdate,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> ProjectCostsRead:
    try:
        return update_project_costs(db, ctx=ctx, project_id=project_id, body=body)
    except ProjectCostsNotFound as exc:
        raise HTTPException(status_code=404, detail=NOT_FOUND) from exc
    except InvalidCostCategory as exc:
        raise HTTPException(status_code=422, detail=f"Categoria de custo inválida: {exc}.") from exc


EXCEL_SUFFIXES = (".xlsx", ".xlsm")


def _excel_upload(file: UploadFile) -> tuple[bytes, str]:
    name = (file.filename or "ficheiro").rsplit("/", 1)[-1].rsplit("\\", 1)[-1][:200]
    if not name.lower().endswith(EXCEL_SUFFIXES):
        raise HTTPException(status_code=422, detail="Escolha o Excel do Financial (.xlsm ou .xlsx).")
    # Rotas síncronas: a leitura do Excel (~1 s) corre na threadpool, não no event loop.
    content = file.file.read(MAX_UPLOAD_BYTES + 1)
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="O ficheiro excede o limite de 25 MB.")
    return content, name


@router.post(
    "/{project_id}/costs/financial-excel/preview",
    response_model=FinancialExcelPreview,
    dependencies=[Depends(permission_denied_message("Sem permissão para importar os custos deste projeto."))],
)
def preview_financial_excel_endpoint(
    project_id: uuid.UUID,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> FinancialExcelPreview:
    """Lê o Excel e mostra o que seria importado, sem gravar."""
    content, name = _excel_upload(file)
    try:
        return preview_financial_excel(db, ctx=ctx, project_id=project_id, content=content, file_name=name)
    except ProjectCostsNotFound as exc:
        raise HTTPException(status_code=404, detail=NOT_FOUND) from exc
    except FinancialExcelError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.post(
    "/{project_id}/costs/financial-excel",
    response_model=ProjectCostsRead,
    dependencies=[Depends(permission_denied_message("Sem permissão para importar os custos deste projeto."))],
)
def import_financial_excel_endpoint(
    project_id: uuid.UUID,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> ProjectCostsRead:
    """Grava os custos por categoria e o preço de venda do Excel do Financial."""
    content, name = _excel_upload(file)
    try:
        return import_financial_excel(db, ctx=ctx, project_id=project_id, content=content, file_name=name)
    except ProjectCostsNotFound as exc:
        raise HTTPException(status_code=404, detail=NOT_FOUND) from exc
    except FinancialExcelError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


ACTUAL_NOT_FOUND = "Custo real não encontrado nesta obra."
_EDIT_DENIED = [Depends(permission_denied_message("Sem permissão para registar custos reais neste projeto."))]


def _actual_errors(exc: Exception) -> HTTPException:
    if isinstance(exc, ProjectCostsNotFound):
        return HTTPException(status_code=404, detail=NOT_FOUND)
    if isinstance(exc, ActualCostNotFound):
        return HTTPException(status_code=404, detail=ACTUAL_NOT_FOUND)
    return HTTPException(status_code=422, detail=f"Categoria de custo inválida: {exc}.")


@router.post("/{project_id}/costs/actual", response_model=ProjectCostsRead, status_code=201, dependencies=_EDIT_DENIED)
def create_actual_cost_endpoint(
    project_id: uuid.UUID,
    body: ProjectActualCostWrite,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> ProjectCostsRead:
    try:
        return create_actual_cost(db, ctx=ctx, project_id=project_id, body=body)
    except (ProjectCostsNotFound, InvalidCostCategory) as exc:
        raise _actual_errors(exc) from exc


@router.put("/{project_id}/costs/actual/{cost_id}", response_model=ProjectCostsRead, dependencies=_EDIT_DENIED)
def update_actual_cost_endpoint(
    project_id: uuid.UUID,
    cost_id: uuid.UUID,
    body: ProjectActualCostWrite,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> ProjectCostsRead:
    try:
        return update_actual_cost(db, ctx=ctx, project_id=project_id, cost_id=cost_id, body=body)
    except (ProjectCostsNotFound, ActualCostNotFound, InvalidCostCategory) as exc:
        raise _actual_errors(exc) from exc


@router.delete("/{project_id}/costs/actual/{cost_id}", response_model=ProjectCostsRead, dependencies=_EDIT_DENIED)
def delete_actual_cost_endpoint(
    project_id: uuid.UUID,
    cost_id: uuid.UUID,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> ProjectCostsRead:
    try:
        return delete_actual_cost(db, ctx=ctx, project_id=project_id, cost_id=cost_id)
    except (ProjectCostsNotFound, ActualCostNotFound) as exc:
        raise _actual_errors(exc) from exc


# ---------------------------------------------------------------- documentos (PDF)

MAX_DOCUMENTS_BYTES = 25 * 1024 * 1024  # por pedido (o nginx aceita 26 MB em /api/)


@router.post(
    "/{project_id}/costs/documents/preview",
    response_model=list[ActualCostDocumentPreview],
    dependencies=_EDIT_DENIED,
)
def preview_actual_cost_documents_endpoint(
    project_id: uuid.UUID,
    files: list[UploadFile] = File(...),
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> list[ActualCostDocumentPreview]:
    """Lê faturas/orçamentos/proformas em PDF e devolve os valores, sem gravar."""
    if len(files) > MAX_DOCUMENTS:
        raise HTTPException(status_code=422, detail=f"No máximo {MAX_DOCUMENTS} documentos de cada vez.")
    loaded: list[tuple[str, bytes]] = []
    total = 0
    for upload in files:
        name = (upload.filename or "documento.pdf").rsplit("/", 1)[-1].rsplit("\\", 1)[-1][:255]
        if not name.lower().endswith(".pdf"):
            raise HTTPException(status_code=422, detail=f"«{name}» não é um PDF.")
        content = upload.file.read(MAX_DOCUMENTS_BYTES + 1)
        total += len(content)
        if total > MAX_DOCUMENTS_BYTES:
            raise HTTPException(status_code=413, detail="Os documentos excedem o limite de 25 MB por envio.")
        loaded.append((name, content))
    try:
        return preview_actual_cost_documents(db, ctx=ctx, project_id=project_id, files=loaded)
    except ProjectCostsNotFound as exc:
        raise HTTPException(status_code=404, detail=NOT_FOUND) from exc


@router.post(
    "/{project_id}/costs/documents",
    response_model=ProjectCostsRead,
    status_code=201,
    dependencies=_EDIT_DENIED,
)
def import_actual_cost_documents_endpoint(
    project_id: uuid.UUID,
    body: ActualCostDocumentsImport,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> ProjectCostsRead:
    """Regista como custos reais os documentos revistos (sem IVA × %)."""
    try:
        return import_actual_cost_documents(db, ctx=ctx, project_id=project_id, body=body)
    except DuplicateDocuments as exc:
        raise HTTPException(
            status_code=409, detail="Já registado nesta obra: " + ", ".join(exc.file_names) + "."
        ) from exc
    except (ProjectCostsNotFound, InvalidCostCategory) as exc:
        raise _actual_errors(exc) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.put(
    "/{project_id}/costs/payment-terms",
    response_model=ProjectCostsRead,
    dependencies=[Depends(permission_denied_message("Sem permissão para editar a faturação deste projeto."))],
)
def update_payment_terms_endpoint(
    project_id: uuid.UUID,
    body: PaymentTermsUpdate,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> ProjectCostsRead:
    """% do preço de venda faturada em cada marco (do contrato de prestação de serviços)."""
    try:
        return update_payment_terms(db, ctx=ctx, project_id=project_id, body=body)
    except ProjectCostsNotFound as exc:
        raise HTTPException(status_code=404, detail=NOT_FOUND) from exc


@router.post(
    "/{project_id}/costs/payment-terms/contract",
    response_model=ContractTermsPreview,
    dependencies=[Depends(permission_denied_message("Sem permissão para editar a faturação deste projeto."))],
)
def preview_contract_terms_endpoint(
    project_id: uuid.UUID,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> ContractTermsPreview:
    """Lê o contrato de empreitada (PDF): preço e % por marco, sem gravar."""
    name = (file.filename or "contrato.pdf").rsplit("/", 1)[-1].rsplit("\\", 1)[-1][:255]
    if not name.lower().endswith(".pdf"):
        raise HTTPException(status_code=422, detail=f"«{name}» não é um PDF.")
    content = file.file.read(MAX_PDF_BYTES + 1)
    if len(content) > MAX_PDF_BYTES:
        raise HTTPException(status_code=413, detail="O contrato excede o limite de 15 MB.")
    try:
        return preview_contract_terms(db, ctx=ctx, project_id=project_id, file_name=name, content=content)
    except ProjectCostsNotFound as exc:
        raise HTTPException(status_code=404, detail=NOT_FOUND) from exc
    except InvoiceReadError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
