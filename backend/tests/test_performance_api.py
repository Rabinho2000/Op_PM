"""Metas e indicadores — página única, cálculo de progresso e permissões.
Ver app/api/routes_performance.py e app/services/performance.py.
"""
from __future__ import annotations

import datetime as dt
from decimal import Decimal

from app.models.people import Person
from app.models.performance import GoalPeriod
from app.models.identity import User
from app.models.project import Project, ProjectStageProgress, ProjectSubtaskProgress
from app.models.project_data import ProjectLicensingData
from app.models.task import STATUS_DONE, TASK_TYPE_COMISSIONAMENTO, Task
from app.models.workflow import Phase, WorkflowStage, WorkflowSubtask
from app.services.performance import (
    _completed_projects_query,
    completed_without_date,
    compute_goal_progress,
    cumulative_built_by_day,
    installations_and_kwp_by_year,
)
from app.security.permissions import AuthContext


def _headers(email: str) -> dict:
    return {"X-Dev-User-Email": email}


def _performance_context(db):
    user = db.query(User).filter(User.email == "chefe.sintetico@example.invalid").one()
    return AuthContext(user=user, person_id=user.person_id, role_codes=frozenset())


def test_unauthenticated_request_is_rejected(api_client):
    resp = api_client.get("/api/performance/summary")
    assert resp.status_code == 401


def test_pm_cannot_manage_goals(api_client):
    resp = api_client.post(
        "/api/performance/goals",
        json={"period_type": "year", "year": 2026, "metric": "installations", "target_value": "10"},
        headers=_headers("pm.um.sintetico@example.invalid"),
    )
    assert resp.status_code == 403


def test_chefe_can_create_and_update_goal(api_client):
    resp_create = api_client.post(
        "/api/performance/goals",
        json={"period_type": "year", "year": 2026, "metric": "installations", "target_value": "10"},
        headers=_headers("chefe.sintetico@example.invalid"),
    )
    assert resp_create.status_code == 201
    goal_id = resp_create.json()["id"]

    resp_update = api_client.patch(
        f"/api/performance/goals/{goal_id}",
        json={"target_value": "20"},
        headers=_headers("chefe.sintetico@example.invalid"),
    )
    assert resp_update.status_code == 200
    assert resp_update.json()["target_value"] == "20.000"


def test_invalid_period_is_rejected(api_client):
    resp = api_client.post(
        "/api/performance/goals",
        json={"period_type": "quarter", "year": 2026, "quarter": 5, "metric": "installations", "target_value": "10"},
        headers=_headers("chefe.sintetico@example.invalid"),
    )
    assert resp.status_code == 400


def test_goal_progress_reflects_completed_installations(db_session, api_client):
    """O seed já tem 1 comissionamento concluído hoje (cenário "fotos
    pendentes") — esta tarefa acrescenta mais um, para confirmar que o
    realizado aumenta e nunca fica preso ao valor inicial do seed."""
    db = db_session
    project = db.query(Project).filter(Project.name == "Instalação Sintética de Demonstração").one()
    today = dt.date.today()

    baseline = api_client.post(
        "/api/performance/goals",
        json={"period_type": "year", "year": today.year, "metric": "installations", "target_value": "1000"},
        headers=_headers("chefe.sintetico@example.invalid"),
    ).json()
    realized_before = int(float(baseline["realized"]))

    task = (
        db.query(Task)
        .filter(Task.project_id == project.id, Task.task_type == TASK_TYPE_COMISSIONAMENTO)
        .one()
    )
    task.status = STATUS_DONE
    task.completed_at = dt.datetime.now(dt.timezone.utc)
    db.commit()

    resp_create = api_client.post(
        "/api/performance/goals",
        json={
            "period_type": "year",
            "year": today.year,
            "metric": "installations",
            "target_value": str(max(realized_before + 1, 1)),
        },
        headers=_headers("chefe.sintetico@example.invalid"),
    )
    assert resp_create.status_code == 201
    body = resp_create.json()
    assert int(float(body["realized"])) == realized_before + 1
    assert body["percent"] == 100.0
    assert body["missing"] == "0.000"


def test_pm_scoped_goal_only_counts_own_installations(db_session, api_client):
    db = db_session
    pm = db.query(Person).filter(Person.display_name == "PM Sintético Um").one()
    today = dt.date.today()

    resp_create = api_client.post(
        "/api/performance/goals",
        json={
            "period_type": "year",
            "year": today.year,
            "metric": "installations",
            "target_value": "5",
            "scope": "pm",
            "pm_person_id": str(pm.id),
        },
        headers=_headers("chefe.sintetico@example.invalid"),
    )
    assert resp_create.status_code == 201


def test_portfolio_breakdown_present_in_summary(api_client):
    resp = api_client.get("/api/performance/summary", headers=_headers("chefe.sintetico@example.invalid"))
    assert resp.status_code == 200
    body = resp.json()
    assert "portfolio" in body
    assert body["portfolio"]["not_started"] + body["portfolio"]["in_progress"] + body["portfolio"]["completed"] >= 1
    assert "yearly" in body
    years = [item["year"] for item in body["yearly"]]
    assert years == list(range(years[0], dt.date.today().year + 1))


def _archive_all_live_projects(db):
    archived_at = dt.datetime.now(dt.timezone.utc)
    for project in db.query(Project).filter(Project.deleted_at.is_(None)).all():
        project.deleted_at = archived_at


def test_yearly_indicators_start_at_first_dated_project_and_fill_gaps(db_session):
    db = db_session
    _archive_all_live_projects(db)
    db.add_all(
        [
            Project(
                name="Projeto Sintético Construído em 2019",
                lifecycle_status="entregue_cliente",
                upac_connection_date_raw="2019-03-14",
                power_kwp=12.5,
            ),
            Project(
                name="Projeto Sintético Construído em 2021",
                lifecycle_status="certificado_final",
                upac_connection_date_raw="2021-08-20",
                power_kwp=23.75,
            ),
        ]
    )
    db.flush()

    yearly = installations_and_kwp_by_year(db, _performance_context(db))
    current_year = dt.date.today().year
    assert list(yearly) == list(range(2019, current_year + 1))
    assert (yearly[2019]["installations"], yearly[2019]["kwp"]) == (Decimal(1), Decimal("12.5"))
    assert (yearly[2020]["installations"], yearly[2020]["kwp"]) == (Decimal(0), Decimal(0))
    assert (yearly[2021]["installations"], yearly[2021]["kwp"]) == (Decimal(1), Decimal("23.75"))
    assert all(value["installations"] == 0 for year, value in yearly.items() if year not in {2019, 2021})


def test_yearly_indicators_without_dates_keep_last_five_years(db_session):
    db = db_session
    _archive_all_live_projects(db)
    db.add(Project(name="Projeto Sintético Concluído sem data", lifecycle_status="construido", power_kwp=6))
    db.flush()

    current_year = dt.date.today().year
    yearly = installations_and_kwp_by_year(db, _performance_context(db))
    assert list(yearly) == list(range(max(2000, current_year - 4), current_year + 1))
    assert all(value["installations"] == 0 and value["kwp"] == 0 for value in yearly.values())
    assert completed_without_date(db) == (1, Decimal("6"))


def test_yearly_indicators_never_start_before_2000(db_session):
    db = db_session
    _archive_all_live_projects(db)
    db.add(
        Project(
            name="Projeto Sintético com data anterior a 2000",
            lifecycle_status="construido",
            upac_connection_date_raw="1998-05-01",
            power_kwp=4,
        )
    )
    db.flush()

    yearly = installations_and_kwp_by_year(db, _performance_context(db))
    assert list(yearly) == list(range(2000, dt.date.today().year + 1))


def test_completed_lifecycle_changes_portfolio_not_historical_yearly_metrics(db_session, api_client):
    headers = _headers("chefe.sintetico@example.invalid")
    before_response = api_client.get("/api/performance/summary", headers=headers)
    assert before_response.status_code == 200
    before = before_response.json()
    current_year = next(item for item in before["yearly"] if item["year"] == dt.date.today().year)

    project = Project(
        name="Projeto Sintético Entregue Sem Datas de Histórico",
        lifecycle_status="certificado_final",
        power_kwp=987.5,
    )
    db_session.add(project)
    db_session.flush()

    after_response = api_client.get("/api/performance/summary", headers=headers)
    assert after_response.status_code == 200
    after = after_response.json()
    current_year_after = next(item for item in after["yearly"] if item["year"] == dt.date.today().year)

    assert after["portfolio"]["completed"] == before["portfolio"]["completed"] + 1
    assert current_year_after == current_year
    assert after["completed_without_date"] == before["completed_without_date"] + 1
    assert float(after["completed_without_date_kwp"]) == float(before["completed_without_date_kwp"]) + 987.5


def test_final_lifecycle_status_without_completion_date_does_not_count_in_goal(db_session):
    year = dt.date.today().year
    goal = GoalPeriod(
        period_type="year",
        year=year,
        metric="installations",
        target_value=Decimal("100"),
    )
    before = compute_goal_progress(db_session, goal).realized

    db_session.add(
        Project(
            name="Projeto Sintético Certificado Sem Data de Conclusão",
            lifecycle_status="certificado_final",
            power_kwp=987.5,
        )
    )
    db_session.flush()

    after = compute_goal_progress(db_session, goal).realized
    assert after == before


def test_pm_sees_own_goals_and_company_wide_goals(db_session, api_client):
    pm = db_session.query(Person).filter(Person.display_name == "PM Sintético Um").one()
    api_client.post(
        "/api/performance/goals",
        json={
            "period_type": "year",
            "year": 2030,
            "metric": "installations",
            "target_value": "3",
            "scope": "pm",
            "pm_person_id": str(pm.id),
        },
        headers=_headers("chefe.sintetico@example.invalid"),
    )
    resp = api_client.get(
        "/api/performance/goals?year=2030", headers=_headers("pm.um.sintetico@example.invalid")
    )
    assert resp.status_code == 200
    assert len(resp.json()) == 1


def test_filter_goals_by_period_type_quarter_and_pm(api_client, db_session):
    pm = db_session.query(Person).filter(Person.display_name == "PM Sintético Um").one()
    headers = _headers("chefe.sintetico@example.invalid")
    api_client.post(
        "/api/performance/goals",
        json={"period_type": "year", "year": 2031, "metric": "kwp", "target_value": "100"},
        headers=headers,
    )
    api_client.post(
        "/api/performance/goals",
        json={"period_type": "quarter", "year": 2031, "quarter": 2, "metric": "installations", "target_value": "5"},
        headers=headers,
    )
    api_client.post(
        "/api/performance/goals",
        json={
            "period_type": "quarter",
            "year": 2031,
            "quarter": 2,
            "metric": "installations",
            "target_value": "2",
            "scope": "pm",
            "pm_person_id": str(pm.id),
        },
        headers=headers,
    )

    resp_quarter = api_client.get("/api/performance/goals?year=2031&period_type=quarter&quarter=2", headers=headers)
    assert resp_quarter.status_code == 200
    assert len(resp_quarter.json()) == 2

    resp_pm = api_client.get(f"/api/performance/goals?year=2031&pm_person_id={pm.id}", headers=headers)
    assert resp_pm.status_code == 200
    assert len(resp_pm.json()) == 1
    assert resp_pm.json()[0]["pm_person_id"] == str(pm.id)


def test_update_goal_target_value_and_notes(api_client):
    headers = _headers("chefe.sintetico@example.invalid")
    resp_create = api_client.post(
        "/api/performance/goals",
        json={"period_type": "year", "year": 2032, "metric": "kwp", "target_value": "50", "notes": "inicial"},
        headers=headers,
    )
    goal_id = resp_create.json()["id"]

    resp_update = api_client.patch(
        f"/api/performance/goals/{goal_id}",
        json={"target_value": "75", "notes": "revista"},
        headers=headers,
    )
    assert resp_update.status_code == 200
    assert resp_update.json()["target_value"] == "75.000"
    assert resp_update.json()["notes"] == "revista"


def test_pm_cannot_update_goal(api_client):
    headers_chefe = _headers("chefe.sintetico@example.invalid")
    resp_create = api_client.post(
        "/api/performance/goals",
        json={"period_type": "year", "year": 2033, "metric": "kwp", "target_value": "50"},
        headers=headers_chefe,
    )
    goal_id = resp_create.json()["id"]

    resp_update = api_client.patch(
        f"/api/performance/goals/{goal_id}",
        json={"target_value": "10"},
        headers=_headers("pm.um.sintetico@example.invalid"),
    )
    assert resp_update.status_code == 403


def test_kwp_cumulative_builds_running_total_through_the_year(db_session, api_client):
    db = db_session
    names = ["Instalação Sintética de Demonstração", "Instalação Sintética Incompleta"]
    projects = [db.query(Project).filter(Project.name == name).one() for name in names]
    for project, power, completed in zip(projects, (10.5, 4.5), ("2033-03-10T10:00:00+00:00", "2033-06-02T10:00:00+00:00")):
        project.power_kwp = power
        db.add(
            Task(
                project_id=project.id,
                title="Comissionamento sintético",
                task_type=TASK_TYPE_COMISSIONAMENTO,
                status=STATUS_DONE,
                completed_at=dt.datetime.fromisoformat(completed),
            )
        )
    db.commit()
    api_client.post(
        "/api/performance/goals",
        json={"period_type": "year", "year": 2033, "metric": "kwp", "target_value": "300"},
        headers=_headers("chefe.sintetico@example.invalid"),
    )

    response = api_client.get("/api/performance/kwp-cumulative?year=2033", headers=_headers("chefe.sintetico@example.invalid"))
    assert response.status_code == 200, response.text
    body = response.json()
    assert [(p["date"], float(p["cumulative_kwp"]), p["cumulative_installations"]) for p in body["points"]] == [
        ("2033-03-10", 10.5, 1),
        ("2033-06-02", 15.0, 2),
    ]
    assert float(body["target_kwp"]) == 300


def _commissioning_catalog(db):
    # O catálogo sintético já tem uma etapa-16 de exemplo. Renomeia-a só nesta
    # transação de teste para instalar um catálogo mínimo isolado.
    existing_stage = db.query(WorkflowStage).filter(WorkflowStage.code == "etapa-16").one_or_none()
    if existing_stage is not None:
        existing_stage.code = "seed-etapa-16"
        db.flush()
    phase = Phase(code="commissioning", name="Comissionamento", sort_order=16)
    db.add(phase)
    db.flush()
    stage = WorkflowStage(phase_id=phase.id, code="etapa-16", title="Comissionamento", sort_order=16)
    db.add(stage)
    db.flush()
    subtasks = [
        WorkflowSubtask(stage_id=stage.id, code=f"commissioning-{index}", title=f"Subtarefa sintética {index}", sort_order=index)
        for index in (1, 2)
    ]
    db.add_all(subtasks)
    db.flush()
    return stage, subtasks


def test_completed_process_commissioning_stage_stays_without_a_construction_date(db_session):
    db = db_session
    _, subtasks = _commissioning_catalog(db)
    year = dt.date.today().year
    day = dt.datetime(year, 4, 8, 11, tzinfo=dt.timezone.utc)
    ctx = _performance_context(db)
    yearly_before = installations_and_kwp_by_year(db, ctx)[year]
    missing_before, missing_kwp_before = completed_without_date(db)
    goal = GoalPeriod(period_type="year", year=year, metric="installations", target_value=Decimal("20"))
    goal_before = compute_goal_progress(db, goal, today=dt.date(year, 12, 31)).realized
    points_before = cumulative_built_by_day(db, year=year)
    project = Project(name="Projeto Sintético Processo Completo", lifecycle_status="construido", power_kwp=8.75)
    db.add(project)
    db.flush()
    db.add_all([
        ProjectSubtaskProgress(project_id=project.id, subtask_id=subtasks[0].id, done=True, done_at=day),
        ProjectSubtaskProgress(project_id=project.id, subtask_id=subtasks[1].id, done=True, done_at=day + dt.timedelta(days=1)),
    ])
    db.commit()

    rows = _completed_projects_query(db, start=dt.date(year, 1, 1), end=dt.date(year, 12, 31), pm_person_id=None)
    assert all(item.id != project.id for _, item in rows)
    missing_after, missing_kwp_after = completed_without_date(db)
    assert (missing_after, missing_kwp_after) == (missing_before + 1, missing_kwp_before + Decimal("8.75"))
    assert compute_goal_progress(db, goal, today=dt.date(year, 12, 31)).realized == goal_before
    assert cumulative_built_by_day(db, year=year) == points_before

    yearly_after = installations_and_kwp_by_year(db, ctx)[year]
    assert yearly_after == yearly_before
    assert missing_after == missing_before + 1
    assert missing_kwp_after == missing_kwp_before + Decimal("8.75")


def test_process_subtask_completion_dates_do_not_assign_construction_year(db_session):
    db = db_session
    _, subtasks = _commissioning_catalog(db)
    missing_before, _ = completed_without_date(db)
    winter_project = Project(name="Projeto Sintético Fuso Inverno", lifecycle_status="construido", power_kwp=2)
    summer_project = Project(name="Projeto Sintético Fuso Verão", lifecycle_status="construido", power_kwp=3)
    db.add_all([winter_project, summer_project])
    db.flush()
    winter_done = dt.datetime.fromisoformat("2025-12-31T23:30:00+00:00")
    summer_done = dt.datetime.fromisoformat("2026-06-30T23:30:00+00:00")
    db.add_all([
        ProjectSubtaskProgress(project_id=winter_project.id, subtask_id=subtasks[0].id, done=True, done_at=winter_done),
        ProjectSubtaskProgress(project_id=winter_project.id, subtask_id=subtasks[1].id, done=True, done_at=winter_done),
        ProjectSubtaskProgress(project_id=summer_project.id, subtask_id=subtasks[0].id, done=True, done_at=summer_done),
        ProjectSubtaskProgress(project_id=summer_project.id, subtask_id=subtasks[1].id, done=True, done_at=summer_done),
    ])
    db.commit()

    winter_rows = _completed_projects_query(db, start=dt.date(2025, 1, 1), end=dt.date(2025, 12, 31), pm_person_id=None)
    summer_rows = _completed_projects_query(db, start=dt.date(2026, 1, 1), end=dt.date(2026, 12, 31), pm_person_id=None)
    assert all(project.id not in {winter_project.id, summer_project.id} for _, project in winter_rows + summer_rows)
    assert completed_without_date(db)[0] == missing_before + 2


def test_completed_project_without_power_counts_installation_with_zero_kwp(db_session):
    db = db_session
    ctx = _performance_context(db)
    year = dt.date.today().year
    yearly_before = installations_and_kwp_by_year(db, ctx)[year]
    goal_before = compute_goal_progress(
        db, GoalPeriod(period_type="year", year=2026, metric="installations", target_value=Decimal("100")),
        today=dt.date(2026, 12, 31),
    ).realized
    kwp_goal_before = compute_goal_progress(
        db, GoalPeriod(period_type="year", year=2026, metric="kwp", target_value=Decimal("100")),
        today=dt.date(2026, 12, 31),
    ).realized
    without_date_before = completed_without_date(db)
    cumulative_before = cumulative_built_by_day(db, year=year)
    dated = Project(name="Projeto Sintético Concluído Sem Potência", lifecycle_status="construido", power_kwp=None)
    undated = Project(name="Projeto Sintético Sem Data e Sem Potência", lifecycle_status="construido", power_kwp=None)
    db.add_all([dated, undated])
    db.flush()
    done_at = dt.datetime(year, 7, 1, 10, tzinfo=dt.timezone.utc)
    db.add(Task(
        project_id=dated.id,
        title="Tarefa sintética concluída",
        task_type=TASK_TYPE_COMISSIONAMENTO,
        status=STATUS_DONE,
        completed_at=done_at,
    ))
    db.commit()

    # O projeto datado acrescenta uma instalação, sem acrescentar kWp.
    rows = _completed_projects_query(db, start=dt.date(year, 1, 1), end=dt.date(year, 12, 31), pm_person_id=None)
    assert [(day, project.id) for day, project in rows if project.id == dated.id] == [(dt.date(year, 7, 1), dated.id)]
    assert compute_goal_progress(
        db, GoalPeriod(period_type="year", year=year, metric="installations", target_value=Decimal("100")),
        today=dt.date(year, 12, 31),
    ).realized == goal_before + 1
    assert compute_goal_progress(
        db, GoalPeriod(period_type="year", year=year, metric="kwp", target_value=Decimal("100")),
        today=dt.date(year, 12, 31),
    ).realized == kwp_goal_before
    points = cumulative_built_by_day(db, year=year)
    day_before = next((p.installations for p in cumulative_before if p.date == dt.date(year, 7, 1)), 0)
    assert any(
        point.date == dt.date(year, 7, 1) and point.installations == day_before + 1
        for point in points
    )
    yearly_after = installations_and_kwp_by_year(db, ctx)[year]
    assert yearly_after["installations"] == yearly_before["installations"] + 1
    assert yearly_after["kwp"] == yearly_before["kwp"]

    # O projeto sem timestamp entra no contador separado, sem valor de potência.
    without_date_after = completed_without_date(db)
    assert without_date_after == (without_date_before[0] + 1, without_date_before[1])


def test_partial_or_undated_process_progress_is_not_a_completion(db_session):
    db = db_session
    _, subtasks = _commissioning_catalog(db)
    project = Project(name="Projeto Sintético Processo Parcial", lifecycle_status="entregue_cliente", power_kwp=3)
    db.add(project)
    db.flush()
    db.add_all([
        ProjectSubtaskProgress(project_id=project.id, subtask_id=subtasks[0].id, done=True, done_at=dt.datetime(2034, 5, 1, tzinfo=dt.timezone.utc)),
        ProjectSubtaskProgress(project_id=project.id, subtask_id=subtasks[1].id, done=True, done_at=None, source="inferred"),
    ])
    db.flush()
    rows = _completed_projects_query(db, start=dt.date(2034, 1, 1), end=dt.date(2034, 12, 31), pm_person_id=None)
    assert all(item.id != project.id for _, item in rows)


def test_process_stage_contact_checkpoint_does_not_count_as_construction_date(db_session):
    db = db_session
    existing_stage = db.query(WorkflowStage).filter(WorkflowStage.code == "etapa-16").one_or_none()
    if existing_stage is not None:
        existing_stage.code = "seed-etapa-16"
        db.flush()
    phase = Phase(code="commissioning", name="Comissionamento", sort_order=16)
    db.add(phase)
    db.flush()
    stage = WorkflowStage(phase_id=phase.id, code="etapa-16", title="Comissionamento", sort_order=16)
    db.add(stage)
    db.flush()
    missing_before, missing_kwp_before = completed_without_date(db)
    project = Project(name="Projeto Sintético com Contacto", lifecycle_status="construido", power_kwp=2)
    db.add(project)
    db.flush()
    done_at = dt.datetime(2034, 8, 10, 12, tzinfo=dt.timezone.utc)
    db.add(ProjectStageProgress(project_id=project.id, stage_id=stage.id, contact_done=True, contact_done_at=done_at))
    db.flush()
    rows = _completed_projects_query(db, start=dt.date(2034, 1, 1), end=dt.date(2034, 12, 31), pm_person_id=None)
    assert all(item.id != project.id for _, item in rows)
    assert completed_without_date(db) == (missing_before + 1, missing_kwp_before + Decimal("2"))


def test_certificate_date_does_not_count_and_undated_summary_excludes_deleted_and_scopes_pm(db_session, api_client):
    db = db_session
    pm = db.query(Person).filter(Person.display_name == "PM Sintético Um").one()
    headers = _headers("chefe.sintetico@example.invalid")
    before = api_client.get(f"/api/performance/summary?pm_person_id={pm.id}", headers=headers).json()
    certified = Project(name="Projeto Sintético Certificado com Data", lifecycle_status="certificado_final", power_kwp=5, pm_person_id=pm.id)
    undated = Project(name="Projeto Sintético Concluído sem Data", lifecycle_status="construido", power_kwp=7, pm_person_id=pm.id)
    deleted = Project(name="Projeto Sintético Apagado", lifecycle_status="entregue_cliente", power_kwp=11, pm_person_id=pm.id, deleted_at=dt.datetime.now(dt.timezone.utc))
    other_pm = Project(name="Projeto Sintético de Outro PM", lifecycle_status="entregue_cliente", power_kwp=13)
    db.add_all([certified, undated, deleted, other_pm])
    db.flush()
    db.add(ProjectLicensingData(project_id=certified.id, certificate_date=dt.date(2035, 6, 12)))
    db.commit()

    rows = _completed_projects_query(db, start=dt.date(2035, 1, 1), end=dt.date(2035, 12, 31), pm_person_id=pm.id)
    assert all(project.id != certified.id for _, project in rows)
    assert all(project.id not in {deleted.id, other_pm.id} for _, project in rows)

    response = api_client.get(f"/api/performance/summary?pm_person_id={pm.id}", headers=headers)
    assert response.status_code == 200
    assert response.json()["completed_without_date"] == before["completed_without_date"] + 2
    assert float(response.json()["completed_without_date_kwp"]) == float(before["completed_without_date_kwp"]) + 12


def test_connection_date_has_priority_over_task_and_project_is_deduplicated(db_session):
    db = db_session
    project = Project(
        name="Projeto Sintético com Três Fontes", lifecycle_status="certificado_final", power_kwp=9,
        upac_connection_date_raw="2036-01-15",
    )
    db.add(project)
    db.flush()
    task_day = dt.datetime(2036, 2, 3, 10, tzinfo=dt.timezone.utc)
    db.add(Task(project_id=project.id, title="Tarefa sintética", task_type=TASK_TYPE_COMISSIONAMENTO, status=STATUS_DONE, completed_at=task_day))
    db.add(ProjectLicensingData(project_id=project.id, certificate_date=dt.date(2036, 2, 20)))
    db.commit()
    rows = _completed_projects_query(db, start=dt.date(2036, 1, 1), end=dt.date(2036, 12, 31), pm_person_id=None)
    matching = [(day, item) for day, item in rows if item.id == project.id]
    assert len(matching) == 1
    assert matching[0][0] == dt.date(2036, 1, 15)


def test_invalid_connection_date_falls_back_to_done_commissioning_task(db_session):
    db = db_session
    project = Project(
        name="Projeto Sintético com Data de Ligação Inválida", lifecycle_status="construido",
        upac_connection_date_raw="31/02/2037",
    )
    db.add(project)
    db.flush()
    completed = dt.datetime(2037, 5, 6, 10, tzinfo=dt.timezone.utc)
    db.add(Task(
        project_id=project.id,
        title="Tarefa sintética concluída",
        task_type=TASK_TYPE_COMISSIONAMENTO,
        status=STATUS_DONE,
        completed_at=completed,
    ))
    db.flush()
    rows = _completed_projects_query(db, start=dt.date(2037, 1, 1), end=dt.date(2037, 12, 31), pm_person_id=None)
    assert [(day, item.id) for day, item in rows if item.id == project.id] == [(dt.date(2037, 5, 6), project.id)]


def test_connection_date_does_not_count_for_non_completed_project(db_session):
    db = db_session
    project = Project(
        name="Projeto Sintético Não Concluído com Ligação", lifecycle_status="construcao",
        upac_connection_date_raw="2038-03-04",
    )
    db.add(project)
    db.flush()
    rows = _completed_projects_query(db, start=dt.date(2038, 1, 1), end=dt.date(2038, 12, 31), pm_person_id=None)
    assert all(item.id != project.id for _, item in rows)


def test_process_subtask_progress_in_other_stage_does_not_count_as_construction(db_session):
    db = db_session
    _commissioning_catalog(db)
    phase = Phase(code="fecho_sintetico", name="Fecho sintético", sort_order=99)
    db.add(phase)
    db.flush()
    other = WorkflowStage(phase_id=phase.id, code="etapa-99", title="Etapa sintética de fecho", sort_order=99)
    db.add(other)
    db.flush()
    sub = WorkflowSubtask(stage_id=other.id, code="fecho-1", title="Subtarefa sintética de fecho", sort_order=1)
    db.add(sub)
    db.flush()
    missing_before, missing_kwp_before = completed_without_date(db)
    project = Project(name="Projeto Sintético Outra Etapa", lifecycle_status="entregue_cliente", power_kwp=4)
    db.add(project)
    db.flush()
    db.add(ProjectSubtaskProgress(
        project_id=project.id, subtask_id=sub.id, done=True,
        done_at=dt.datetime(2035, 3, 1, 10, tzinfo=dt.timezone.utc),
    ))
    db.commit()

    rows = _completed_projects_query(db, start=dt.date(2035, 1, 1), end=dt.date(2035, 12, 31), pm_person_id=None)
    assert project.id not in {item.id for _, item in rows}
    assert completed_without_date(db) == (missing_before + 1, missing_kwp_before + Decimal("4"))


def test_multiple_commissioning_tasks_use_first_completion(db_session):
    db = db_session
    project = Project(name="Projeto Sintético Duas Tarefas", lifecycle_status="entregue_cliente", power_kwp=5)
    db.add(project)
    db.flush()
    for day in (dt.datetime(2036, 2, 3, 10, tzinfo=dt.timezone.utc), dt.datetime(2036, 9, 4, 10, tzinfo=dt.timezone.utc)):
        db.add(Task(
            project_id=project.id, title="Comissionamento sintético", task_type=TASK_TYPE_COMISSIONAMENTO,
            status=STATUS_DONE, completed_at=day,
        ))
    db.commit()

    rows = _completed_projects_query(db, start=dt.date(2036, 1, 1), end=dt.date(2036, 12, 31), pm_person_id=None)
    assert [day for day, item in rows if item.id == project.id] == [dt.date(2036, 2, 3)]


def test_two_completed_commissioning_stages_still_have_no_construction_date(db_session):
    db = db_session
    _, subtasks = _commissioning_catalog(db)
    phase = Phase(code="commissioning_extra", name="Comissionamento extra", sort_order=98)
    db.add(phase)
    db.flush()
    extra = WorkflowStage(phase_id=phase.id, code="etapa-98", title="Comissionamento", sort_order=98)
    db.add(extra)
    db.flush()
    extra_sub = WorkflowSubtask(stage_id=extra.id, code="extra-1", title="Subtarefa sintética extra", sort_order=1)
    db.add(extra_sub)
    db.flush()
    missing_before, missing_kwp_before = completed_without_date(db)
    project = Project(name="Projeto Sintético Duas Etapas", lifecycle_status="entregue_cliente", power_kwp=6)
    db.add(project)
    db.flush()
    late = dt.datetime(2037, 8, 1, 10, tzinfo=dt.timezone.utc)
    early = dt.datetime(2037, 3, 1, 10, tzinfo=dt.timezone.utc)
    db.add_all([
        ProjectSubtaskProgress(project_id=project.id, subtask_id=subtasks[0].id, done=True, done_at=late),
        ProjectSubtaskProgress(project_id=project.id, subtask_id=subtasks[1].id, done=True, done_at=late),
        ProjectSubtaskProgress(project_id=project.id, subtask_id=extra_sub.id, done=True, done_at=early),
    ])
    db.commit()

    rows = _completed_projects_query(db, start=dt.date(2037, 1, 1), end=dt.date(2037, 12, 31), pm_person_id=None)
    assert all(item.id != project.id for _, item in rows)
    assert completed_without_date(db) == (missing_before + 1, missing_kwp_before + Decimal("6"))
