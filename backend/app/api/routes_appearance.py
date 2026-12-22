"""Aparência pessoal: GET/PUT /api/me/appearance. Qualquer pessoa autenticada
lê e altera só a sua; não há leitura das preferências de outras pessoas."""
from __future__ import annotations

import json

from fastapi import APIRouter, Depends
from pydantic import ValidationError
from sqlalchemy.orm import Session

from app.db import get_db
from app.models.appearance import UserAppearancePreference
from app.schemas.appearance import AppearanceRead, AppearanceSettings
from app.security.current_user import get_auth_context
from app.security.permissions import AuthContext

router = APIRouter(prefix="/api/me", tags=["appearance"])


def _row(db: Session, ctx: AuthContext) -> UserAppearancePreference | None:
    return db.query(UserAppearancePreference).filter(UserAppearancePreference.user_id == ctx.user.id).one_or_none()


@router.get("/appearance", response_model=AppearanceRead)
def get_appearance(db: Session = Depends(get_db), ctx: AuthContext = Depends(get_auth_context)) -> AppearanceRead:
    row = _row(db, ctx)
    if row is None:
        return AppearanceRead()
    try:
        settings = AppearanceSettings.model_validate(json.loads(row.settings or "{}"))
    except (ValueError, ValidationError):
        # Um valor antigo que já não é válido volta à predefinição, sem erro.
        return AppearanceRead()
    return AppearanceRead(**settings.model_dump(), saved=True)


@router.put("/appearance", response_model=AppearanceRead)
def put_appearance(
    body: AppearanceSettings, db: Session = Depends(get_db), ctx: AuthContext = Depends(get_auth_context)
) -> AppearanceRead:
    row = _row(db, ctx)
    payload = json.dumps(body.model_dump(), sort_keys=True)
    if row is None:
        row = UserAppearancePreference(user_id=ctx.user.id, settings=payload)
        db.add(row)
    else:
        row.settings = payload
    db.commit()
    return AppearanceRead(**body.model_dump(), saved=True)


@router.delete("/appearance", status_code=204)
def reset_appearance(db: Session = Depends(get_db), ctx: AuthContext = Depends(get_auth_context)) -> None:
    row = _row(db, ctx)
    if row is not None:
        db.delete(row)
        db.commit()
