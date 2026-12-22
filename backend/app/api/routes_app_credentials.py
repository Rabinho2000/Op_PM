"""Credenciais das aplicações da empresa (página "Credenciais").

Mesmas regras das credenciais de portais por projeto:

* A password é cifrada (Fernet) antes de tocar na BD; sem chave configurada a
  escrita/revelação falha fechado com 503 — nunca grava em claro.
* Lista, criação e edição nunca devolvem a password, só `has_password`.
* Só `POST /{id}/reveal` a devolve, com permissão própria, `Cache-Control:
  no-store`, e fica registado no histórico quem a viu (sem o valor).
* Erros de validação respondem 422 sem eco do corpo (`NoEchoRoute`).
"""
from __future__ import annotations

import datetime as dt
import uuid

from fastapi import APIRouter, Depends, HTTPException, Response
from sqlalchemy.orm import Session

from app.api.no_echo_route import NoEchoRoute
from app.config import Settings, get_settings
from app.db import get_db
from app.models.app_credential import AppCredential, AppCredentialHistory
from app.models.people import Person
from app.schemas.app_credential import (
    AppCredentialCreate,
    AppCredentialHistoryRead,
    AppCredentialRead,
    AppCredentialReveal,
    AppCredentialUpdate,
)
from app.security.current_user import get_auth_context
from app.security.perm import Perm
from app.security.permissions import AuthContext
from app.security.secret_box import SecretBoxDecryptError, SecretBoxUnavailable, decrypt_secret, encrypt_secret

router = APIRouter(prefix="/api/app-credentials", tags=["app-credentials"], route_class=NoEchoRoute)

_FIELD_LABELS = {"name": "nome", "url": "endereço", "username": "utilizador", "email": "email", "notes": "notas"}


def _require(ctx: AuthContext, perm: Perm, message: str) -> None:
    if not ctx.has_permission(perm):
        raise HTTPException(status_code=403, detail=message)


def _person_names(db: Session, ids: set[uuid.UUID | None]) -> dict[uuid.UUID, str]:
    wanted = [i for i in ids if i is not None]
    if not wanted:
        return {}
    rows = db.query(Person.id, Person.display_name).filter(Person.id.in_(wanted)).all()
    return {row[0]: row[1] for row in rows}


def _to_read(credential: AppCredential, names: dict[uuid.UUID, str]) -> AppCredentialRead:
    return AppCredentialRead(
        id=credential.id,
        name=credential.name,
        url=credential.url,
        username=credential.username,
        email=credential.email,
        notes=credential.notes,
        has_password=credential.password_encrypted is not None,
        updated_at=credential.updated_at,
        updated_by_name=names.get(credential.updated_by_person_id) if credential.updated_by_person_id else None,
    )


def _read_one(db: Session, credential: AppCredential) -> AppCredentialRead:
    return _to_read(credential, _person_names(db, {credential.updated_by_person_id}))


def _encrypt_or_503(settings: Settings, password: str) -> str:
    try:
        return encrypt_secret(settings, password)
    except SecretBoxUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


def _credential_or_404(db: Session, credential_id: uuid.UUID) -> AppCredential:
    credential = db.get(AppCredential, credential_id)
    if credential is None or credential.deleted_at is not None:
        raise HTTPException(status_code=404, detail="Credencial não encontrada.")
    return credential


def _log(db: Session, credential: AppCredential, action: str, person_id: uuid.UUID | None, detail: str | None = None) -> None:
    db.add(AppCredentialHistory(credential_id=credential.id, action=action, detail=detail, person_id=person_id))


@router.get("", response_model=list[AppCredentialRead])
def list_app_credentials(
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> list[AppCredentialRead]:
    _require(ctx, Perm.APP_CREDENTIALS_VIEW, "Sem permissão para ver as credenciais das aplicações.")
    rows = db.query(AppCredential).filter(AppCredential.deleted_at.is_(None)).all()
    rows.sort(key=lambda c: c.name.casefold())
    names = _person_names(db, {c.updated_by_person_id for c in rows})
    return [_to_read(c, names) for c in rows]


@router.post("", response_model=AppCredentialRead, status_code=201)
def create_app_credential(
    body: AppCredentialCreate,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
    settings: Settings = Depends(get_settings),
) -> AppCredentialRead:
    _require(ctx, Perm.APP_CREDENTIALS_EDIT, "Sem permissão para editar as credenciais das aplicações.")
    encrypted = _encrypt_or_503(settings, body.password) if body.password else None
    credential = AppCredential(
        name=body.name,
        url=body.url,
        username=body.username,
        email=body.email,
        notes=body.notes,
        password_encrypted=encrypted,
        updated_by_person_id=ctx.person_id,
    )
    db.add(credential)
    db.flush()
    _log(db, credential, "created", ctx.person_id, "com password" if encrypted else None)
    db.commit()
    db.refresh(credential)
    return _read_one(db, credential)


@router.patch("/{credential_id}", response_model=AppCredentialRead)
def update_app_credential(
    credential_id: uuid.UUID,
    body: AppCredentialUpdate,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
    settings: Settings = Depends(get_settings),
) -> AppCredentialRead:
    _require(ctx, Perm.APP_CREDENTIALS_EDIT, "Sem permissão para editar as credenciais das aplicações.")
    credential = _credential_or_404(db, credential_id)
    changes = body.model_dump(exclude_unset=True)
    password_given = "password" in changes
    raw_password = changes.pop("password", None)
    if "name" in changes and changes["name"] is None:
        changes.pop("name")
    changed = [field for field, value in changes.items() if getattr(credential, field) != value]
    for field in changed:
        setattr(credential, field, changes[field])
    if changed:
        _log(db, credential, "updated", ctx.person_id, ", ".join(_FIELD_LABELS[f] for f in changed))
    if password_given:
        if raw_password:
            credential.password_encrypted = _encrypt_or_503(settings, raw_password)
            _log(db, credential, "password_changed", ctx.person_id)
        elif credential.password_encrypted is not None:
            credential.password_encrypted = None
            _log(db, credential, "password_removed", ctx.person_id)
    if changed or password_given:
        credential.updated_by_person_id = ctx.person_id
    db.commit()
    db.refresh(credential)
    return _read_one(db, credential)


@router.delete("/{credential_id}", status_code=204)
def delete_app_credential(
    credential_id: uuid.UUID,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> None:
    _require(ctx, Perm.APP_CREDENTIALS_EDIT, "Sem permissão para editar as credenciais das aplicações.")
    credential = _credential_or_404(db, credential_id)
    credential.password_encrypted = None
    credential.deleted_at = dt.datetime.now(dt.timezone.utc)
    credential.deleted_by_person_id = ctx.person_id
    _log(db, credential, "deleted", ctx.person_id)
    db.commit()


@router.post("/{credential_id}/reveal", response_model=AppCredentialReveal)
def reveal_app_credential(
    credential_id: uuid.UUID,
    response: Response,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
    settings: Settings = Depends(get_settings),
) -> AppCredentialReveal:
    response.headers["Cache-Control"] = "no-store"
    response.headers["Pragma"] = "no-cache"
    _require(ctx, Perm.APP_CREDENTIALS_REVEAL, "Sem permissão para ver passwords das aplicações.")
    credential = _credential_or_404(db, credential_id)
    if credential.password_encrypted is None:
        raise HTTPException(status_code=409, detail="Esta credencial não tem password definida.")
    try:
        password = decrypt_secret(settings, credential.password_encrypted)
    except SecretBoxUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except SecretBoxDecryptError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    # Regista antes de devolver: se o registo falhar, a password não sai.
    _log(db, credential, "revealed", ctx.person_id)
    db.commit()
    return AppCredentialReveal(id=credential.id, password=password)


@router.get("/{credential_id}/history", response_model=list[AppCredentialHistoryRead])
def app_credential_history(
    credential_id: uuid.UUID,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> list[AppCredentialHistoryRead]:
    _require(ctx, Perm.APP_CREDENTIALS_EDIT, "Sem permissão para ver o histórico das credenciais.")
    credential = _credential_or_404(db, credential_id)
    rows = (
        db.query(AppCredentialHistory)
        .filter(AppCredentialHistory.credential_id == credential.id)
        .order_by(AppCredentialHistory.created_at.desc())
        .limit(200)
        .all()
    )
    names = _person_names(db, {r.person_id for r in rows})
    return [
        AppCredentialHistoryRead(
            action=r.action,
            detail=r.detail,
            person_name=names.get(r.person_id) if r.person_id else None,
            created_at=r.created_at,
        )
        for r in rows
    ]
