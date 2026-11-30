"""API dos custos esperados (categorias do Financial) e preço de venda de uma obra."""
from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.db import get_db
from app.schemas.project_costs import ProjectCostsRead, ProjectCostsUpdate
from app.security.current_user import get_auth_context
from app.security.guards import permission_denied_message
from app.security.permissions import AuthContext
from app.services.project_costs import (
    InvalidCostCategory,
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
