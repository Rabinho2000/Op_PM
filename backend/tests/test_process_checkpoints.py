"""Caixas de etapas-chave da lista de projetos (process_checkpoints)."""
from __future__ import annotations

import pytest

from app.config import get_settings
from app.models.project import Project
from app.models.workflow import WorkflowStage

CHEFE = "chefe.sintetico@example.invalid"
COMERCIAL = "comercial.sintetico@example.invalid"
OWN = "Instalação Sintética de Demonstração"


def _h(email: str) -> dict:
    return {"X-Dev-User-Email": email}


def _stage(db, code: str) -> WorkflowStage:
    return db.query(WorkflowStage).filter(WorkflowStage.code == code).one()


def _row(api_client, project: Project, email: str = CHEFE) -> dict:
    response = api_client.get("/api/projects?is_active=true", headers=_h(email))
    assert response.status_code == 200, response.text
    return next(item for item in response.json() if item["id"] == str(project.id))


@pytest.fixture
def no_configured_stages(monkeypatch):
    monkeypatch.setattr(get_settings(), "process_checkpoint_stages", "")


def test_checkpoint_found_by_stage_title_and_mirrors_stage_progress(api_client, db_session, no_configured_stages):
    stage = _stage(db_session, "etapa-06")
    stage.title = "Visita Técnica ao local"
    db_session.flush()
    project = db_session.query(Project).filter(Project.name == OWN).one()

    catalog = api_client.get("/api/process/checkpoints", headers=_h(CHEFE)).json()
    by_key = {item["key"]: item for item in catalog}
    assert list(by_key) == ["visita_tecnica", "projeto_eletrotecnico", "fps", "dgeg"]
    assert by_key["visita_tecnica"]["stage_id"] == str(stage.id)
    assert by_key["dgeg"]["stage_id"] is None

    row = _row(api_client, project)
    assert row["process_checkpoints"]["visita_tecnica"] is False
    assert row["process_checkpoints"]["dgeg"] is None
    assert row["can_update_process"] is True

    # Marcar a caixa = marcar a etapa inteira no processo (e vice-versa).
    marked = api_client.patch(
        f"/api/projects/{project.id}/process/stages/{stage.id}/subtasks", headers=_h(CHEFE), json={"done": True}
    )
    assert marked.status_code == 200, marked.text
    assert _row(api_client, project)["process_checkpoints"]["visita_tecnica"] is True

    cleared = api_client.patch(
        f"/api/projects/{project.id}/process/stages/{stage.id}/subtasks", headers=_h(CHEFE), json={"done": False}
    )
    assert cleared.status_code == 200
    assert _row(api_client, project)["process_checkpoints"]["visita_tecnica"] is False


def test_configured_stage_codes_take_precedence(api_client, db_session, monkeypatch):
    monkeypatch.setattr(get_settings(), "process_checkpoint_stages", "fps=etapa-05, dgeg=etapa-13, lixo=etapa-01")
    catalog = {item["key"]: item for item in api_client.get("/api/process/checkpoints", headers=_h(CHEFE)).json()}
    assert catalog["fps"]["stage_code"] == "etapa-05"
    assert catalog["dgeg"]["stage_code"] == "etapa-13"


def test_checkpoint_catalog_requires_project_visibility(api_client, db_session):
    from app.models.identity import User
    from app.models.people import Person

    person = Person(display_name="Sem papéis sintético", email="sem.papeis.cp@example.invalid", is_active=True)
    db_session.add(person)
    db_session.flush()
    db_session.add(User(person_id=person.id, email=person.email, is_active=True))
    db_session.flush()
    assert api_client.get("/api/process/checkpoints", headers=_h(person.email)).status_code == 403
    assert api_client.get("/api/process/checkpoints", headers=_h(COMERCIAL)).status_code == 200
