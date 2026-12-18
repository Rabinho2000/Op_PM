from __future__ import annotations

import datetime as dt

from app.config import get_settings
from app.models.identity import Permission, Role, RolePermission
from app.models.installer import Installer
from app.models.project import Project, ProjectHistory, ProjectSubtaskProgress
from app.models.project_data import ProjectDataHistory, ProjectLicensingData
from app.models.project_payments import ProjectPaymentMilestone
from app.models.workflow import WorkflowStage, WorkflowSubtask
from app.services.process_checkpoints import resolve_checkpoints

PM = "pm.um.sintetico@example.invalid"
NEW_PERMISSIONS = (
    "project.list_checkpoints_edit_all",
    "project.list_provisional_certificate_edit_all",
    "project.installer_edit_all_pm",
    "payment.edit_all_pm",
)


def _headers(email: str = PM) -> dict[str, str]:
    return {"X-Dev-User-Email": email}


def _foreign_project(db, *, deleted: bool = False) -> Project:
    project = Project(
        name="Projeto Sintético Alheio para Lista Global",
        client_name="Cliente Sentinela Alheio",
        client_contact="Contacto Sentinela Alheio",
        client_email="sentinela.alheio@example.invalid",
        address="Morada Sentinela Alheia",
        lat=38.7,
        lon=-9.1,
        notes="Nota Sentinela Alheia",
        is_active=True,
        lifecycle_status="preparacao",
        start_date=dt.date(2026, 1, 2),
        work_start_date=dt.date(2027, 2, 1),
        work_end_date=dt.date(2027, 2, 12),
        work_dates_estimated=True,
        deleted_at=dt.datetime.now(dt.timezone.utc) if deleted else None,
    )
    db.add(project)
    db.flush()
    return project


def _remove_pm_permissions(db, codes=NEW_PERMISSIONS) -> None:
    role = db.query(Role).filter(Role.code == "project_manager").one()
    permission_ids = db.query(Permission.id).filter(Permission.code.in_(codes)).subquery()
    db.query(RolePermission).filter(
        RolePermission.role_id == role.id,
        RolePermission.permission_id.in_(permission_ids),
    ).delete(synchronize_session=False)
    db.flush()


def _checkpoint_stages(db, monkeypatch):
    monkeypatch.setattr(get_settings(), "process_checkpoint_stages", "")
    visit = db.query(WorkflowStage).filter(WorkflowStage.code == "etapa-06").one()
    visit.title = "Visita Técnica ao local"
    db.flush()
    resolved = resolve_checkpoints(db)
    checkpoint_stage_ids = {item.stage.id for item in resolved if item.stage is not None}
    target = next(item.stage for item in resolved if item.spec.key == "visita_tecnica")
    other = db.query(WorkflowStage).filter(~WorkflowStage.id.in_(checkpoint_stage_ids)).first()
    assert other is not None
    return target, other


def test_pm_can_edit_four_list_scopes_with_redacted_responses_and_audit(db_session, api_client, monkeypatch):
    project = _foreign_project(db_session)
    target_stage, other_stage = _checkpoint_stages(db_session, monkeypatch)
    db_session.add(
        ProjectLicensingData(
            project_id=project.id,
            dgeg_number="LICENCIAMENTO_SENTINELA",
            comments="COMENTARIO_SENTINELA",
        )
    )
    db_session.flush()

    detail = api_client.get(f"/api/projects/{project.id}", headers=_headers())
    assert detail.status_code == 200
    row = detail.json()
    assert row["can_view_project_scope"] is False
    assert row["process_checkpoints"]["visita_tecnica"] is False
    assert row["can_edit_list_checkpoints"] is True
    assert row["can_view_list_provisional_certificate"] is True
    assert row["can_edit_list_provisional_certificate"] is True
    assert row["can_set_installer"] is True
    assert row["can_view_list_payments"] is True
    assert row["can_edit_list_payments"] is True
    assert row["can_update_process"] is False
    assert row["can_edit_licensing_data"] is False
    assert row["can_plan_work"] is False
    assert row["can_edit_payments"] is False
    assert row["client_email"] is None and row["address"] is None and row["lat"] is None
    assert row["notes"] == ""
    assert "LICENCIAMENTO_SENTINELA" not in detail.text
    assert "COMENTARIO_SENTINELA" not in detail.text
    assert api_client.get(f"/api/projects/{project.id}/process", headers=_headers()).status_code == 404
    assert api_client.get(f"/api/projects/{project.id}/licensing-data", headers=_headers()).status_code == 404

    # A caixa altera a etapa resolvida e a resposta não contém o Processo.
    checkpoint = api_client.patch(
        f"/api/projects/{project.id}/process/stages/{target_stage.id}/subtasks",
        json={"done": True},
        headers=_headers(),
    )
    assert checkpoint.status_code == 200, checkpoint.text
    assert checkpoint.json()["id"] == str(project.id)
    assert "phases" not in checkpoint.json() and "summary" not in checkpoint.json()
    subtask_codes = {
        code
        for (code,) in db_session.query(WorkflowSubtask.code).filter(WorkflowSubtask.stage_id == target_stage.id).all()
    }
    assert subtask_codes
    assert db_session.query(ProjectSubtaskProgress).filter(
        ProjectSubtaskProgress.project_id == project.id,
        ProjectSubtaskProgress.done.is_(True),
    ).count() == len(subtask_codes)

    before_progress = db_session.query(ProjectSubtaskProgress).filter(
        ProjectSubtaskProgress.project_id == project.id,
        ProjectSubtaskProgress.subtask_id.in_(
            db_session.query(WorkflowSubtask.id).filter(WorkflowSubtask.stage_id == other_stage.id)
        ),
    ).count()
    denied_stage = api_client.patch(
        f"/api/projects/{project.id}/process/stages/{other_stage.id}/subtasks",
        json={"done": True},
        headers=_headers(),
    )
    assert denied_stage.status_code == 403
    after_progress = db_session.query(ProjectSubtaskProgress).filter(
        ProjectSubtaskProgress.project_id == project.id,
        ProjectSubtaskProgress.subtask_id.in_(
            db_session.query(WorkflowSubtask.id).filter(WorkflowSubtask.stage_id == other_stage.id)
        ),
    ).count()
    assert after_progress == before_progress == 0

    # A data date is accepted alone; a mixed PATCH is rejected before upsert.
    cert = api_client.patch(
        f"/api/projects/{project.id}/licensing-data",
        json={"provisional_certificate_date": "2026-03-04"},
        headers=_headers(),
    )
    assert cert.status_code == 200, cert.text
    assert cert.json()["id"] == str(project.id)
    assert cert.json()["provisional_certificate_date"] == "2026-03-04"
    assert "LICENCIAMENTO_SENTINELA" not in cert.text
    assert "COMENTARIO_SENTINELA" not in cert.text
    mixed_cert = api_client.patch(
        f"/api/projects/{project.id}/licensing-data",
        json={"provisional_certificate_date": "2026-03-05", "dgeg_number": "ALTERACAO_PROIBIDA"},
        headers=_headers(),
    )
    assert mixed_cert.status_code == 403
    licensing = db_session.query(ProjectLicensingData).filter_by(project_id=project.id).one()
    assert licensing.provisional_certificate_date == dt.date(2026, 3, 4)
    assert licensing.dgeg_number == "LICENCIAMENTO_SENTINELA"
    assert db_session.query(ProjectDataHistory).filter(
        ProjectDataHistory.project_id == project.id,
        ProjectDataHistory.field_name == "provisional_certificate_date",
    ).one().changed_by_person_id is not None

    # Installer selection returns only the redacted list DTO and leaves dates untouched.
    installer = Installer(name="Instalador Sintético Novo", name_key="instalador sintetico novo", is_active=True)
    db_session.add(installer)
    db_session.flush()
    assert api_client.get("/api/installers", headers=_headers()).status_code == 200
    plan = api_client.patch(
        f"/api/projects/{project.id}/work-plan",
        json={"installer_id": str(installer.id), "installer_team_id": None},
        headers=_headers(),
    )
    assert plan.status_code == 200, plan.text
    assert plan.json()["installer_id"] == str(installer.id)
    assert plan.json()["installer_name"] == installer.name
    assert plan.json()["installer_team_id"] is None
    assert plan.json()["work_start_date"] is None and plan.json()["work_end_date"] is None
    assert "2027-02-01" not in plan.text
    forbidden_plan = api_client.patch(
        f"/api/projects/{project.id}/work-plan",
        json={"installer_id": None, "installer_team_id": None, "work_start_date": "2027-03-01"},
        headers=_headers(),
    )
    assert forbidden_plan.status_code == 403
    project_after_plan = db_session.query(Project).filter_by(id=project.id).one()
    assert project_after_plan.installer_id == installer.id
    assert project_after_plan.work_start_date == dt.date(2027, 2, 1)
    assert project_after_plan.work_dates_estimated is True
    forbidden_team = api_client.patch(
        f"/api/projects/{project.id}/work-plan",
        json={"installer_id": str(installer.id), "installer_team_id": "00000000-0000-0000-0000-000000000001"},
        headers=_headers(),
    )
    assert forbidden_team.status_code == 403
    assert api_client.patch(f"/api/projects/{project.id}", json={"notes": "não permitido"}, headers=_headers()).status_code == 403

    # The PM sees and updates payment milestones through the finance API.
    summary = next(
        item for item in api_client.get("/api/projects", headers=_headers()).json() if item["id"] == str(project.id)
    )
    assert summary["payments"] is not None and summary["payment_invoices"] is not None
    assert summary["payment_milestones"] is not None
    payment_read = api_client.get(f"/api/projects/{project.id}/payments", headers=_headers())
    assert payment_read.status_code == 200
    paid = api_client.put(
        f"/api/projects/{project.id}/payments/adjudicacao", json={"received": True}, headers=_headers()
    )
    assert paid.status_code == 200, paid.text
    assert paid.json()["received"] is True and paid.json()["invoiced"] is True
    updated_summary = next(
        item for item in api_client.get("/api/projects", headers=_headers()).json() if item["id"] == str(project.id)
    )
    assert updated_summary["payments"]["adjudicacao"] is True
    assert updated_summary["payment_invoices"]["adjudicacao"] is True
    payment_history = db_session.query(ProjectHistory).filter(
        ProjectHistory.project_id == project.id,
        ProjectHistory.field_name.like("payment.adjudicacao.%"),
    ).all()
    assert payment_history and all(entry.changed_by_person_id is not None for entry in payment_history)

    assert api_client.get(f"/api/projects/{project.id}/history", headers=_headers()).status_code == 404


def test_pm_without_new_permissions_stays_in_own_scope(db_session, api_client, monkeypatch):
    project = _foreign_project(db_session)
    _remove_pm_permissions(db_session)
    detail = api_client.get(f"/api/projects/{project.id}", headers=_headers())
    assert detail.status_code == 200
    assert detail.json()["process_checkpoints"] is None
    assert detail.json()["provisional_certificate_date"] is None
    assert detail.json()["installer_id"] is None
    assert detail.json()["payments"] is None
    assert detail.json()["can_edit_list_checkpoints"] is False
    assert detail.json()["can_set_installer"] is False
    assert detail.json()["can_edit_list_provisional_certificate"] is False
    assert detail.json()["can_edit_list_payments"] is False

    target, _other = _checkpoint_stages(db_session, monkeypatch)
    assert api_client.patch(
        f"/api/projects/{project.id}/process/stages/{target.id}/subtasks",
        json={"done": True},
        headers=_headers(),
    ).status_code == 404
    assert api_client.patch(
        f"/api/projects/{project.id}/licensing-data",
        json={"provisional_certificate_date": "2026-04-04"},
        headers=_headers(),
    ).status_code == 404
    assert api_client.patch(
        f"/api/projects/{project.id}/work-plan",
        json={"installer_id": None, "installer_team_id": None},
        headers=_headers(),
    ).status_code == 404
    assert api_client.put(
        f"/api/projects/{project.id}/payments/adjudicacao", json={"received": True}, headers=_headers()
    ).status_code == 404
    db_session.refresh(project)
    assert project.installer_id is None
    assert db_session.query(ProjectLicensingData).filter_by(project_id=project.id).count() == 0
    assert db_session.query(ProjectPaymentMilestone).filter_by(project_id=project.id).count() == 0


def test_pm_without_checkpoint_permission_gets_404_for_foreign_stage_write(db_session, api_client, monkeypatch):
    project = _foreign_project(db_session)
    target, _other = _checkpoint_stages(db_session, monkeypatch)
    _remove_pm_permissions(db_session, ("project.list_checkpoints_edit_all",))

    response = api_client.patch(
        f"/api/projects/{project.id}/process/stages/{target.id}/subtasks",
        json={"done": True},
        headers=_headers(),
    )

    assert response.status_code == 404
    assert db_session.query(ProjectSubtaskProgress).filter_by(project_id=project.id).count() == 0


def test_deleted_project_rejects_all_four_list_writes_without_changes(db_session, api_client, monkeypatch):
    project = _foreign_project(db_session, deleted=True)
    target, _other = _checkpoint_stages(db_session, monkeypatch)
    installer = Installer(name="Instalador Sintético Apagado", name_key="instalador sintetico apagado", is_active=True)
    db_session.add(installer)
    db_session.flush()
    path = f"/api/projects/{project.id}"
    assert api_client.patch(
        f"{path}/process/stages/{target.id}/subtasks", json={"done": True}, headers=_headers()
    ).status_code == 404
    assert api_client.patch(
        f"{path}/licensing-data", json={"provisional_certificate_date": "2026-04-04"}, headers=_headers()
    ).status_code == 404
    assert api_client.patch(
        f"{path}/work-plan", json={"installer_id": str(installer.id), "installer_team_id": None}, headers=_headers()
    ).status_code == 404
    assert api_client.put(
        f"{path}/payments/adjudicacao", json={"received": True}, headers=_headers()
    ).status_code == 404
    assert db_session.query(ProjectHistory).filter_by(project_id=project.id).count() == 0
    assert db_session.query(ProjectSubtaskProgress).filter_by(project_id=project.id).count() == 0
    assert db_session.query(ProjectLicensingData).filter_by(project_id=project.id).count() == 0
    assert db_session.query(ProjectPaymentMilestone).filter_by(project_id=project.id).count() == 0
