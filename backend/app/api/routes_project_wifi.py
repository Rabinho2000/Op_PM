"""Palavra-passe do Wi-Fi da instalação (comunicação do sistema com a cloud).

Mesmas regras das passwords de portais e do PIN/PUK dos SIM:

* A leitura dos dados de comunicação nunca a traz — só `has_wifi_password`.
* Definir/remover: `project.credentials.edit` + `can_edit_project`.
* Ver: `POST .../reveal` com `project.credentials.reveal`; regista primeiro no
  histórico e responde com `Cache-Control: no-store`.
* Sem chave de cifra → 503, nada gravado. 422 sem eco do corpo.
"""
from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, HTTPException, Response
from sqlalchemy.orm import Session

from app.api.deps import get_visible_project_or_404
from app.api.no_echo_route import NoEchoRoute
from app.config import Settings, get_settings
from app.db import get_db
from app.models.project import Project
from app.schemas.project_data import ProjectCommunicationDataRead, WifiPasswordReveal, WifiPasswordUpdate
from app.security.current_user import get_auth_context
from app.security.permissions import AuthContext, can_edit_project_credentials, can_reveal_project_credential
from app.security.secret_box import SecretBoxDecryptError, SecretBoxUnavailable, decrypt_secret, encrypt_secret
from app.services.project_data import get_communication_data, record_wifi_password_reveal, set_wifi_password

router = APIRouter(prefix="/api/projects", tags=["project-wifi"], route_class=NoEchoRoute)


@router.put("/{project_id}/communication-data/wifi-password", response_model=ProjectCommunicationDataRead)
def set_wifi_password_endpoint(
    project_id: uuid.UUID,
    body: WifiPasswordUpdate,
    db: Session = Depends(get_db),
    project: Project = Depends(get_visible_project_or_404),
    ctx: AuthContext = Depends(get_auth_context),
    settings: Settings = Depends(get_settings),
) -> ProjectCommunicationDataRead:
    if not can_edit_project_credentials(ctx, project):
        raise HTTPException(status_code=403, detail="Sem permissão para definir a palavra-passe do Wi-Fi.")
    token: str | None = None
    if body.password:
        try:
            token = encrypt_secret(settings, body.password)
        except SecretBoxUnavailable as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
    data = set_wifi_password(db, project_id=project_id, encrypted_password=token, changed_by_person_id=ctx.person_id)
    return ProjectCommunicationDataRead.from_model(data)


@router.post("/{project_id}/communication-data/wifi-password/reveal", response_model=WifiPasswordReveal)
def reveal_wifi_password_endpoint(
    project_id: uuid.UUID,
    response: Response,
    db: Session = Depends(get_db),
    project: Project = Depends(get_visible_project_or_404),
    ctx: AuthContext = Depends(get_auth_context),
    settings: Settings = Depends(get_settings),
) -> WifiPasswordReveal:
    response.headers["Cache-Control"] = "no-store"
    response.headers["Pragma"] = "no-cache"
    if not can_reveal_project_credential(ctx, project):
        raise HTTPException(status_code=403, detail="Sem permissão para ver a palavra-passe do Wi-Fi.")
    data = get_communication_data(db, project_id)
    if data is None or data.wifi_password_encrypted is None:
        raise HTTPException(status_code=409, detail="Este projeto não tem palavra-passe do Wi-Fi.")
    try:
        password = decrypt_secret(settings, data.wifi_password_encrypted)
    except SecretBoxUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except SecretBoxDecryptError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    # Regista antes de devolver: se o registo falhar, a palavra-passe não sai.
    record_wifi_password_reveal(db, data=data, revealed_by_person_id=ctx.person_id)
    return WifiPasswordReveal(password=password)
