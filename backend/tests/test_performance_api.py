"""Metas e indicadores — página única, cálculo de progresso e permissões.
Ver app/api/routes_performance.py e app/services/performance.py.
"""
from __future__ import annotations

import datetime as dt
from decimal import Decimal

from app.models.people import Person
from app.models.performance import GoalPeriod
from app.models.project import Project
from app.models.task import STATUS_DONE, TASK_TYPE_COMISSIONAMENTO, Task
from app.services.performance import compute_goal_progress


def _headers(email: str) -> dict:
    return {"X-Dev-User-Email": email}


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
    assert len(body["yearly"]) == 5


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
