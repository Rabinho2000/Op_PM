"""Endpoints dos dados satélite do projeto: instalação, licenciamento,
comunicação/M2M, e o histórico combinado das três. Toda a escrita passa
por `app/services/project_data.py`. Ver docs/PLAN_OPERATIONS_MVP.md
secção 2.1.
"""
from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from app.db import get_db
from app.services.billing import notify_billing_ready
from app.models.people import Person
from app.schemas.project_data import (
    ProjectCommunicationDataRead,
    ProjectCommunicationDataUpdate,
    ProjectDataHistoryRead,
    ProjectInstallationDataRead,
    ProjectInstallationDataUpdate,
    ProjectLicensingDataRead,
    ProjectLicensingDataUpdate,
)
from app.security.current_user import get_auth_context
from app.security.perm import Perm
from app.security.permissions import (
    AuthContext,
    can_view_project,
    can_edit_project_communication_data,
    can_edit_project_installation_data,
    can_edit_project_licensing_data,
    can_edit_list_provisional_certificate,
    can_view_project_communication_data,
    can_view_project_credentials,
    can_view_project_installation_data,
    can_view_project_licensing_data,
    can_view_project_surplus_contracts,
)
from app.services.project_data import (
    ENTITY_TYPE_COMMUNICATION,
    ENTITY_TYPE_CREDENTIAL,
    ENTITY_TYPE_INSTALLATION,
    ENTITY_TYPE_LICENSING,
    ENTITY_TYPE_SURPLUS,
    derive_licensing_state,
    get_communication_data,
    get_installation_data,
    get_licensing_data,
    list_data_history,
    upsert_communication_data,
    upsert_installation_data,
    upsert_licensing_data,
)
from app.api.deps import get_visible_project_or_404, visible_project_or_404
from app.models.project import Project
from app.services.projects import get_project_channel_project
from app.schemas.projects import ProjectRead

router = APIRouter(prefix="/api/projects", tags=["project-data"])


@router.get("/{project_id}/installation-data", response_model=ProjectInstallationDataRead)
def get_installation_data_endpoint(
    project_id: uuid.UUID,
    db: Session = Depends(get_db),
    project: Project = Depends(get_visible_project_or_404),
    ctx: AuthContext = Depends(get_auth_context),
) -> ProjectInstallationDataRead:
    if not can_view_project_installation_data(ctx, project):
        raise HTTPException(status_code=403, detail="Sem permissão para ver dados de instalação.")
    data = get_installation_data(db, project_id)
    if data is None:
        return ProjectInstallationDataRead(project_id=project_id)
    return ProjectInstallationDataRead.model_validate(data)


@router.patch("/{project_id}/installation-data", response_model=ProjectInstallationDataRead)
def update_installation_data_endpoint(
    project_id: uuid.UUID,
    body: ProjectInstallationDataUpdate,
    db: Session = Depends(get_db),
    project: Project = Depends(get_visible_project_or_404),
    ctx: AuthContext = Depends(get_auth_context),
) -> ProjectInstallationDataRead:
    if not can_edit_project_installation_data(ctx, project):
        raise HTTPException(status_code=403, detail="Sem permissão para editar dados de instalação.")
    changes = body.model_dump(exclude_unset=True)
    data = upsert_installation_data(
        db, project_id=project_id, changes=changes, changed_by_person_id=ctx.person_id
    )
    return ProjectInstallationDataRead.model_validate(data)


def _licensing_read(data) -> ProjectLicensingDataRead:
    read = ProjectLicensingDataRead.model_validate(data)
    read.licensing_state = derive_licensing_state(data)
    return read


@router.get("/{project_id}/licensing-data", response_model=ProjectLicensingDataRead)
def get_licensing_data_endpoint(
    project_id: uuid.UUID,
    db: Session = Depends(get_db),
    project: Project = Depends(get_visible_project_or_404),
    ctx: AuthContext = Depends(get_auth_context),
) -> ProjectLicensingDataRead:
    if not can_view_project_licensing_data(ctx, project):
        raise HTTPException(status_code=403, detail="Sem permissão para ver dados de licenciamento.")
    data = get_licensing_data(db, project_id)
    if data is None:
        return ProjectLicensingDataRead(project_id=project_id)
    return _licensing_read(data)


@router.patch("/{project_id}/licensing-data", response_model=ProjectLicensingDataRead | ProjectRead)
def update_licensing_data_endpoint(
    project_id: uuid.UUID,
    body: ProjectLicensingDataUpdate,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> ProjectLicensingDataRead | ProjectRead:
    if ctx.has_permission(Perm.PROJECT_LIST_PROVISIONAL_CERTIFICATE_EDIT_ALL):
        project = get_project_channel_project(db, ctx, project_id)
        if project is None:
            raise HTTPException(status_code=404, detail="Projeto não encontrado ou sem permissão para o ver.")
    else:
        project = visible_project_or_404(db, ctx, project_id)

    full_edit = can_edit_project_licensing_data(ctx, project)
    narrow_edit = not full_edit and can_edit_list_provisional_certificate(ctx, project)
    if not full_edit and not narrow_edit:
        raise HTTPException(status_code=403, detail="Sem permissão para editar dados de licenciamento.")
    changes = body.model_dump(exclude_unset=True)
    if narrow_edit and (
        not changes or set(changes) != {"provisional_certificate_date"}
    ):
        raise HTTPException(
            status_code=403,
            detail="Só pode alterar a data do certificado provisório deste projeto na lista.",
        )
    data = upsert_licensing_data(db, project_id=project_id, changes=changes, changed_by_person_id=ctx.person_id)
    if changes.get("provisional_certificate_date") is not None:
        # Certificado provisório com a obra entregue: o certificado final pode ser faturado.
        if notify_billing_ready(db, project):
            db.commit()
    if not can_view_project(ctx, project):
        from app.api.routes_projects import _to_read

        return _to_read(db, project, ctx)
    return _licensing_read(data)


@router.get("/{project_id}/communication-data", response_model=ProjectCommunicationDataRead)
def get_communication_data_endpoint(
    project_id: uuid.UUID,
    db: Session = Depends(get_db),
    project: Project = Depends(get_visible_project_or_404),
    ctx: AuthContext = Depends(get_auth_context),
) -> ProjectCommunicationDataRead:
    if not can_view_project_communication_data(ctx, project):
        raise HTTPException(status_code=403, detail="Sem permissão para ver dados de comunicação.")
    data = get_communication_data(db, project_id)
    if data is None:
        return ProjectCommunicationDataRead(project_id=project_id)
    return ProjectCommunicationDataRead.from_model(data)


@router.patch("/{project_id}/communication-data", response_model=ProjectCommunicationDataRead)
def update_communication_data_endpoint(
    project_id: uuid.UUID,
    body: ProjectCommunicationDataUpdate,
    db: Session = Depends(get_db),
    project: Project = Depends(get_visible_project_or_404),
    ctx: AuthContext = Depends(get_auth_context),
) -> ProjectCommunicationDataRead:
    if not can_edit_project_communication_data(ctx, project):
        raise HTTPException(status_code=403, detail="Sem permissão para editar dados de comunicação.")
    changes = body.model_dump(exclude_unset=True)
    data = upsert_communication_data(
        db, project_id=project_id, changes=changes, changed_by_person_id=ctx.person_id
    )
    return ProjectCommunicationDataRead.from_model(data)


@router.get("/{project_id}/data-history", response_model=list[ProjectDataHistoryRead])
def get_data_history_endpoint(
    project_id: uuid.UUID,
    entity_type: str | None = Query(
        default=None, description="installation | licensing | communication | credential | surplus"
    ),
    db: Session = Depends(get_db),
    project: Project = Depends(get_visible_project_or_404),
    ctx: AuthContext = Depends(get_auth_context),
) -> list[ProjectDataHistoryRead]:
    permissions_by_type = {
        ENTITY_TYPE_INSTALLATION: can_view_project_installation_data(ctx, project),
        ENTITY_TYPE_LICENSING: can_view_project_licensing_data(ctx, project),
        ENTITY_TYPE_COMMUNICATION: can_view_project_communication_data(ctx, project),
        ENTITY_TYPE_CREDENTIAL: can_view_project_credentials(ctx, project),
        ENTITY_TYPE_SURPLUS: can_view_project_surplus_contracts(ctx, project),
    }
    if entity_type is not None:
        if entity_type not in permissions_by_type:
            raise HTTPException(status_code=400, detail="Tipo de histórico inválido.")
        if not permissions_by_type[entity_type]:
            raise HTTPException(status_code=403, detail="Sem permissão para ver este histórico.")
        allowed_types = {entity_type}
    else:
        allowed_types = {kind for kind, allowed in permissions_by_type.items() if allowed}
    entries = list_data_history(
        db,
        project_id,
        entity_type=entity_type,
        allowed_entity_types=allowed_types,
    )
    result: list[ProjectDataHistoryRead] = []
    for entry in entries:
        data = ProjectDataHistoryRead.model_validate(entry)
        if entry.changed_by_person_id:
            person = db.get(Person, entry.changed_by_person_id)
            data.changed_by_person_name = person.display_name if person else None
        result.append(data)
    return result
