"""IDs externos estáveis: nunca o nome do projeto como chave de
correspondência (corrige C-07 do sistema legado)."""
from __future__ import annotations

import datetime as dt

import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy.exc import IntegrityError

from app.api.routes_projects import _to_read, get_project_by_clickup_task_id_endpoint
from app.models.identity import User
from app.models.project import Project, ProjectExternalId, ProjectHistory
from app.schemas.projects import ProjectUpdate
from app.security.permissions import PermissionDenied, load_auth_context
from app.services.projects import DuplicateClickupTaskId, update_project


def _context(db, email: str):
    user = db.query(User).filter(User.email == email).one()
    return load_auth_context(db, user)


def test_external_id_unique_per_source_system(db_session):
    db = db_session
    project = Project(name="Projeto Sintético para IDs Externos")
    db.add(project)
    db.flush()

    db.add(ProjectExternalId(project_id=project.id, source_system="clickup", external_id="cu_dup_test"))
    db.flush()

    db.add(ProjectExternalId(project_id=project.id, source_system="clickup", external_id="cu_dup_test"))
    with pytest.raises(IntegrityError):
        db.flush()
    db.rollback()


def test_same_external_id_allowed_across_different_source_systems(db_session):
    db = db_session
    project = Project(name="Projeto Sintético Multi-Fonte")
    db.add(project)
    db.flush()

    db.add(ProjectExternalId(project_id=project.id, source_system="clickup", external_id="shared_ref_001"))
    db.add(ProjectExternalId(project_id=project.id, source_system="financial", external_id="shared_ref_001"))
    db.flush()  # não deve levantar — a unicidade é por (source_system, external_id)
    db.rollback()


def test_project_name_change_does_not_affect_external_id_mapping(db_session):
    """A correspondência com o ClickUp sobrevive a uma renomeação do
    projeto — ao contrário do `clickup_sync.py` legado, que dependia do
    nome exato."""
    db = db_session
    project = Project(name="Nome Original Sintético")
    db.add(project)
    db.flush()
    db.add(ProjectExternalId(project_id=project.id, source_system="clickup", external_id="cu_stable_001"))
    db.flush()

    project.name = "Nome Renomeado Sintético"
    db.flush()

    link = (
        db.query(ProjectExternalId)
        .filter(ProjectExternalId.source_system == "clickup", ProjectExternalId.external_id == "cu_stable_001")
        .one()
    )
    assert link.project_id == project.id
    db.rollback()


def test_clickup_task_id_can_be_set_read_replaced_and_cleared_with_history(db_session, api_client):
    db = db_session
    project = db.query(Project).filter(Project.name == "Instalação Sintética de Demonstração").one()
    headers = {"X-Dev-User-Email": "chefe.sintetico@example.invalid"}

    set_response = api_client.patch(
        f"/api/projects/{project.id}",
        json={"clickup_task_id": "  task_01-ab  "},
        headers=headers,
    )
    assert set_response.status_code == 200, set_response.text
    assert set_response.json()["clickup_task_id"] == "task_01-ab"

    detail = api_client.get(f"/api/projects/{project.id}", headers=headers)
    assert detail.status_code == 200
    assert detail.json()["clickup_task_id"] == "task_01-ab"
    by_id = api_client.get("/api/projects/by-external/clickup/task_01-ab", headers=headers)
    assert by_id.status_code == 200
    assert by_id.json()["id"] == str(project.id)

    listed = api_client.get("/api/projects", headers=headers)
    assert listed.status_code == 200
    listed_project = next(row for row in listed.json() if row["id"] == str(project.id))
    assert listed_project["clickup_task_id"] is None

    replace_response = api_client.patch(
        f"/api/projects/{project.id}", json={"clickup_task_id": "task_02"}, headers=headers
    )
    assert replace_response.status_code == 200, replace_response.text
    assert replace_response.json()["clickup_task_id"] == "task_02"
    assert api_client.get("/api/projects/by-external/clickup/task_01-ab", headers=headers).status_code == 404
    assert db.query(ProjectExternalId).filter_by(project_id=project.id, source_system="clickup").count() == 1

    clear_response = api_client.patch(
        f"/api/projects/{project.id}", json={"clickup_task_id": ""}, headers=headers
    )
    assert clear_response.status_code == 200, clear_response.text
    assert clear_response.json()["clickup_task_id"] is None
    assert db.query(ProjectExternalId).filter_by(project_id=project.id, source_system="clickup").count() == 0

    history = api_client.get(f"/api/projects/{project.id}/history", headers=headers)
    clickup_changes = [row for row in history.json() if row["field_name"] == "clickup_task_id"]
    assert [(row["old_value"], row["new_value"]) for row in reversed(clickup_changes)] == [
        (None, "task_01-ab"),
        ("task_01-ab", "task_02"),
        ("task_02", None),
    ]


@pytest.mark.parametrize("value", ["invalid id", "bad!", "a" * 65, 123])
def test_clickup_task_id_rejects_invalid_values(db_session, api_client, value):
    project = db_session.query(Project).filter(Project.name == "Instalação Sintética de Demonstração").one()
    response = api_client.patch(
        f"/api/projects/{project.id}",
        json={"clickup_task_id": value},
        headers={"X-Dev-User-Email": "chefe.sintetico@example.invalid"},
    )
    assert response.status_code == 422


@pytest.mark.parametrize("deleted", [False, True], ids=["active-project", "deleted-project"])
def test_clickup_task_id_conflict_returns_409_even_for_deleted_project(db_session, api_client, deleted):
    db = db_session
    target = Project(name="Projeto Sintético Alvo do ID")
    other = Project(
        name="Projeto Sintético que já tem o ID",
        deleted_at=dt.datetime.now(dt.timezone.utc) if deleted else None,
    )
    db.add_all([target, other])
    db.flush()
    db.add(ProjectExternalId(project_id=other.id, source_system="clickup", external_id="task_duplicate_01"))
    db.flush()

    response = api_client.patch(
        f"/api/projects/{target.id}",
        json={"clickup_task_id": "task_duplicate_01"},
        headers={"X-Dev-User-Email": "chefe.sintetico@example.invalid"},
    )
    assert response.status_code == 409
    assert "já está ligado a outro projeto" in response.json()["detail"]
    assert db.query(ProjectExternalId).filter_by(project_id=target.id, source_system="clickup").count() == 0


def test_clickup_task_id_write_uses_existing_project_edit_permission(db_session, api_client):
    project = db_session.query(Project).filter(Project.name == "Instalação Sintética de Demonstração").one()
    response = api_client.patch(
        f"/api/projects/{project.id}",
        json={"clickup_task_id": "task_no_edit"},
        headers={"X-Dev-User-Email": "comercial.sintetico@example.invalid"},
    )
    assert response.status_code == 403


def test_clickup_lookup_respects_project_visibility(db_session, api_client):
    db = db_session
    own = db.query(Project).filter(Project.name == "Instalação Sintética de Demonstração").one()
    foreign = Project(name="Projeto Sintético sem âmbito do PM")
    db.add(foreign)
    db.flush()
    db.add_all(
        [
            ProjectExternalId(project_id=own.id, source_system="clickup", external_id="task_visible_01"),
            ProjectExternalId(project_id=foreign.id, source_system="clickup", external_id="task_hidden_01"),
        ]
    )
    db.flush()

    pm_headers = {"X-Dev-User-Email": "pm.um.sintetico@example.invalid"}
    visible = api_client.get("/api/projects/by-external/clickup/task_visible_01", headers=pm_headers)
    hidden = api_client.get("/api/projects/by-external/clickup/task_hidden_01", headers=pm_headers)
    missing = api_client.get("/api/projects/by-external/clickup/not_linked", headers=pm_headers)
    assert visible.status_code == 200
    assert visible.json()["id"] == str(own.id)
    assert visible.json()["clickup_task_id"] == "task_visible_01"
    assert hidden.status_code == 404
    assert missing.status_code == 404


def test_clickup_service_replaces_clears_and_records_each_change(db_session):
    db = db_session
    project = db.query(Project).filter(Project.name == "Instalação Sintética de Demonstração").one()
    ctx = _context(db, "chefe.sintetico@example.invalid")

    update_project(db, project=project, changes=ProjectUpdate(clickup_task_id=" task_service_01 "), ctx=ctx)
    assert _to_read(db, project, ctx, include_clickup_task_id=True).clickup_task_id == "task_service_01"
    update_project(db, project=project, changes=ProjectUpdate(clickup_task_id="task_service_02"), ctx=ctx)
    update_project(db, project=project, changes=ProjectUpdate(clickup_task_id=None), ctx=ctx)

    links = db.query(ProjectExternalId).filter_by(project_id=project.id, source_system="clickup").all()
    assert links == []
    history = (
        db.query(ProjectHistory)
        .filter(ProjectHistory.project_id == project.id, ProjectHistory.field_name == "clickup_task_id")
        .order_by(ProjectHistory.changed_at, ProjectHistory.id)
        .all()
    )
    assert [(row.old_value, row.new_value) for row in history] == [
        (None, "task_service_01"),
        ("task_service_01", "task_service_02"),
        ("task_service_02", None),
    ]


@pytest.mark.parametrize("deleted", [False, True], ids=["active", "deleted"])
def test_clickup_service_rejects_ids_linked_to_another_project(db_session, deleted):
    db = db_session
    target = Project(name="Projeto Sintético Alvo do serviço")
    other = Project(
        name="Projeto Sintético com ligação prévia",
        deleted_at=dt.datetime.now(dt.timezone.utc) if deleted else None,
    )
    db.add_all([target, other])
    db.flush()
    db.add(ProjectExternalId(project_id=other.id, source_system="clickup", external_id="task_service_duplicate"))
    db.flush()

    with pytest.raises(DuplicateClickupTaskId, match="já está ligado a outro projeto"):
        update_project(
            db,
            project=target,
            changes=ProjectUpdate(clickup_task_id="task_service_duplicate"),
            ctx=_context(db, "chefe.sintetico@example.invalid"),
        )


@pytest.mark.parametrize("value", ["invalid id", "bad!", "a" * 65, 123])
def test_clickup_task_id_schema_rejects_invalid_values(value):
    with pytest.raises(ValidationError):
        ProjectUpdate.model_validate({"clickup_task_id": value})
    assert ProjectUpdate.model_validate({"clickup_task_id": "   "}).clickup_task_id is None


def test_clickup_lookup_service_returns_dto_only_with_visibility(db_session):
    db = db_session
    own = db.query(Project).filter(Project.name == "Instalação Sintética de Demonstração").one()
    foreign = Project(name="Projeto Sintético fora do âmbito de consulta")
    db.add(foreign)
    db.flush()
    db.add_all(
        [
            ProjectExternalId(project_id=own.id, source_system="clickup", external_id="task_service_visible"),
            ProjectExternalId(project_id=foreign.id, source_system="clickup", external_id="task_service_hidden"),
        ]
    )
    db.flush()
    ctx = _context(db, "pm.um.sintetico@example.invalid")

    visible = get_project_by_clickup_task_id_endpoint("task_service_visible", db, ctx)
    assert visible.id == own.id
    assert visible.clickup_task_id == "task_service_visible"
    with pytest.raises(HTTPException) as hidden:
        get_project_by_clickup_task_id_endpoint("task_service_hidden", db, ctx)
    assert hidden.value.status_code == 404


def test_clickup_task_id_edit_does_not_expand_pm_permissions(db_session):
    db = db_session
    project = db.query(Project).filter(Project.name == "Instalação Sintética de Demonstração").one()
    with pytest.raises(PermissionDenied):
        update_project(
            db,
            project=project,
            changes=ProjectUpdate(clickup_task_id="task_pm_forbidden"),
            ctx=_context(db, "pm.um.sintetico@example.invalid"),
        )
