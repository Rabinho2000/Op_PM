"""Relatório semanal/mensal: projetos, tarefas, atividade e deslocações dos PMs."""
from __future__ import annotations

import datetime as dt

from app.config import Settings
from app.models.calendar import CalendarEvent
from app.models.people import Person
from app.models.project import Project, ProjectHistory
from app.models.task import Task
from app.services.activity_report import period_for

CHEFE = {"X-Dev-User-Email": "chefe.sintetico@example.invalid"}
PM = {"X-Dev-User-Email": "pm.um.sintetico@example.invalid"}
COMERCIAL = {"X-Dev-User-Email": "comercial.sintetico@example.invalid"}
WEEK_DAY = dt.date(2031, 3, 12)  # quarta-feira
UTC = dt.timezone.utc


def _pm(db) -> Person:
    return db.query(Person).filter(Person.email == "pm.um.sintetico@example.invalid").one()


def _project(db) -> Project:
    return db.query(Project).filter(Project.name == "Instalação Sintética de Demonstração").one()


def _seed(db):
    pm, project = _pm(db), _project(db)
    project.lat, project.lon = 41.55, -8.42
    project.work_start_date = dt.date(2031, 3, 10)
    db.add(
        ProjectHistory(
            project_id=project.id,
            field_name="lifecycle_status",
            old_value="preparacao",
            new_value="construcao",
            changed_by_person_id=pm.id,
            source="ui",
            changed_at=dt.datetime(2031, 3, 11, 10, 0, tzinfo=UTC),
        )
    )
    db.add(
        Task(
            project_id=project.id,
            title="Pedir ligação à rede (sintético)",
            status="done",
            assigned_to_person_id=pm.id,
            completed_at=dt.datetime(2031, 3, 13, 15, 0, tzinfo=UTC),
        )
    )
    db.add(Task(project_id=project.id, title="Tarefa em atraso", status="todo", assigned_to_person_id=pm.id, due_date=dt.date(2031, 3, 1)))
    visit = CalendarEvent(
        title="Visita técnica sintética",
        category="technical_visit",
        status="publicado",
        project_id=project.id,
        assigned_to_person_id=pm.id,
        starts_at=dt.datetime(2031, 3, 12, 9, 30, tzinfo=UTC),
        ends_at=dt.datetime(2031, 3, 12, 11, 30, tzinfo=UTC),
    )
    meeting = CalendarEvent(
        title="Reunião interna",
        category="meeting",
        status="publicado",
        assigned_to_person_id=pm.id,
        starts_at=dt.datetime(2031, 3, 12, 14, 0, tzinfo=UTC),
        ends_at=dt.datetime(2031, 3, 12, 15, 0, tzinfo=UTC),
    )
    cancelled = CalendarEvent(
        title="Visita cancelada",
        category="technical_visit",
        status="cancelado",
        project_id=project.id,
        assigned_to_person_id=pm.id,
        starts_at=dt.datetime(2031, 3, 13, 9, 0, tzinfo=UTC),
        ends_at=dt.datetime(2031, 3, 13, 10, 0, tzinfo=UTC),
    )
    db.add_all([visit, meeting, cancelled])
    db.commit()
    return pm


def _mine(body: dict, pm: Person) -> dict:
    return next(p for p in body["people"] if p["person_id"] == str(pm.id))


def test_periods_follow_the_calendar():
    week = period_for("week", WEEK_DAY)
    assert (week.start, week.end) == (dt.date(2031, 3, 10), dt.date(2031, 3, 16))
    month = period_for("month", dt.date(2031, 2, 14))
    assert (month.start, month.end) == (dt.date(2031, 2, 1), dt.date(2031, 2, 28))
    assert month.label == "fevereiro de 2031"


def test_week_report_for_the_pm(db_session, make_api_client):
    pm = _seed(db_session)
    # Sem ponto de partida explícito (independente do .env local).
    api_client = make_api_client(Settings(app_env="test", auth_enabled=False, REPORT_BASE_LAT="", REPORT_BASE_LON=""))
    resp = api_client.get(f"/api/reports/activity?period=week&date={WEEK_DAY}", headers=PM)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["can_view_all"] is False and body["available_people"] == []
    assert [p["person_id"] for p in body["people"]] == [str(pm.id)]
    mine = _mine(body, pm)
    assert mine["status_changes"][0]["from"] == "Preparação" and mine["status_changes"][0]["to"] == "Construção"
    assert [w["project"] for w in mine["works_starting"]] == ["Instalação Sintética de Demonstração"]
    assert [t["title"] for t in mine["tasks_done"]] == ["Pedir ligação à rede (sintético)"]
    assert mine["tasks_overdue"] >= 1
    # Só a visita conta como deslocação (a reunião não tem local; a cancelada não aconteceu).
    assert [t["title"] for t in mine["trips"]] == ["Visita técnica sintética"]
    assert mine["trips"][0]["hours"] == 2.0
    assert mine["trips"][0]["km"] is None and body["km_configured"] is False


def test_km_estimate_with_base_configured(db_session, make_api_client):
    pm = _seed(db_session)
    client = make_api_client(Settings(app_env="test", auth_enabled=False, REPORT_BASE_LAT=41.15, REPORT_BASE_LON=-8.61))
    body = client.get(f"/api/reports/activity?period=week&date={WEEK_DAY}", headers=PM).json()
    trip = _mine(body, pm)["trips"][0]
    # ~47 km em linha reta Porto→Braga, ×1,3 e ida e volta ≈ 122 km.
    assert 100 < trip["km"] < 140
    assert body["km_configured"] is True
    assert _mine(body, pm)["trips_total"]["km"] == trip["km"]


def test_chefe_sees_every_pm_and_can_filter(db_session, api_client):
    pm = _seed(db_session)
    body = api_client.get(f"/api/reports/activity?period=month&date={WEEK_DAY}", headers=CHEFE).json()
    assert body["can_view_all"] is True
    assert str(pm.id) in [p["person_id"] for p in body["available_people"]]
    only = api_client.get(f"/api/reports/activity?period=month&date={WEEK_DAY}&person_id={pm.id}", headers=CHEFE).json()
    assert [p["person_id"] for p in only["people"]] == [str(pm.id)]


def test_permissions(db_session, api_client):
    pm = _seed(db_session)
    chefe = db_session.query(Person).filter(Person.email == "chefe.sintetico@example.invalid").one()
    assert api_client.get("/api/reports/activity", headers=COMERCIAL).status_code == 403
    assert api_client.get(f"/api/reports/activity?person_id={chefe.id}", headers=PM).status_code == 403
    assert api_client.get(f"/api/reports/activity?person_id={pm.id}", headers=PM).status_code == 200
