"""Catálogo das caixas de etapas-chave da lista de projetos."""
from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.db import get_db
from app.security.current_user import get_auth_context
from app.security.perm import Perm
from app.security.permissions import AuthContext
from app.services.process_checkpoints import resolve_checkpoints

router = APIRouter(prefix="/api/process", tags=["process"])


class ProcessCheckpointRead(BaseModel):
    key: str
    label: str
    # Etapa espelhada; nulos quando o processo carregado não tem etapa correspondente.
    stage_id: uuid.UUID | None
    stage_code: str | None
    stage_title: str | None


@router.get("/checkpoints", response_model=list[ProcessCheckpointRead])
def list_process_checkpoints(
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> list[ProcessCheckpointRead]:
    if not any(ctx.has_permission(p) for p in (Perm.PROJECT_VIEW_ALL, Perm.PROJECT_VIEW_OWN, Perm.PROJECT_VIEW_DELEGATED)):
        raise HTTPException(status_code=403, detail="Sem permissão para ver projetos.")
    return [
        ProcessCheckpointRead(
            key=item.spec.key,
            label=item.spec.label,
            stage_id=item.stage.id if item.stage else None,
            stage_code=item.stage.code if item.stage else None,
            stage_title=item.stage.title if item.stage else None,
        )
        for item in resolve_checkpoints(db)
    ]
