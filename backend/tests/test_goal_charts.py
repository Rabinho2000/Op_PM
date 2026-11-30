"""Visualizações configuráveis da página de metas."""
from __future__ import annotations

import datetime as dt

import pytest

from app.models.project import Project

CHEFE = "chefe.sintetico@example.invalid"
ADMIN = "admin.sintetico@example.invalid"
PM_UM = "pm.um.sintetico@example.invalid"
COMERCIAL = "comercial.sintetico@example.invalid"


def _h(email: str) -> dict[str, str]:
    return {"X-Dev-User-Email": email}


CONFIG = {"chart_type": "bar", "metric": "projects", "group_by": "lifecycle_status", "filters": {"active": "all"}}


def test_only_chefe_and_admin_create_and_everyone_with_performance_views(api_client):
    body = {**CONFIG, "title": "Projetos por estado"}
    assert api_client.post("/api/performance/charts", json=body, headers=_h(PM_UM)).status_code == 403
    assert api_client.post("/api/performance/charts", json=body, headers=_h(COMERCIAL)).status_code == 403
    created = api_client.post("/api/performance/charts", json=body, headers=_h(CHEFE))
    assert created.status_code == 201, created.text
    chart_id = created.json()["id"]
    assert api_client.post("/api/performance/charts", json={**body, "title": "Outro"}, headers=_h(ADMIN)).status_code == 201

    listed = api_client.get("/api/performance/charts", headers=_h(COMERCIAL))
    assert listed.status_code == 200
    assert "Projetos por estado" in [c["title"] for c in listed.json()]

    data = api_client.get(f"/api/performance/charts/{chart_id}/data", headers=_h(COMERCIAL))
    assert data.status_code == 200, data.text
    assert sum(p["value"] for p in data.json()["points"]) == data.json()["project_count"] > 0

    updated = api_client.put(
        f"/api/performance/charts/{chart_id}", json={**body, "title": "Renomeado", "chart_type": "pie"}, headers=_h(CHEFE)
    )
    assert (updated.json()["title"], updated.json()["chart_type"]) == ("Renomeado", "pie")
    assert api_client.delete(f"/api/performance/charts/{chart_id}", headers=_h(PM_UM)).status_code == 403
    assert api_client.delete(f"/api/performance/charts/{chart_id}", headers=_h(CHEFE)).status_code == 204


def test_kwp_by_construction_year_with_filters(api_client, db_session):
    projects = db_session.query(Project).filter(Project.deleted_at.is_(None)).limit(2).all()
    projects[0].work_end_date = dt.date(2024, 6, 1)
    projects[0].power_kwp = 10.5
    projects[1].work_end_date = None
    projects[1].work_start_date = dt.date(2025, 3, 1)
    projects[1].power_kwp = 4.5
    db_session.flush()

    preview = api_client.post(
        "/api/performance/charts/preview",
        json={
            "chart_type": "line",
            "metric": "kwp",
            "group_by": "construction_year",
            "filters": {"construction_years": [2024, 2025], "active": "all"},
        },
        headers=_h(CHEFE),
    )
    assert preview.status_code == 200, preview.text
    points = {p["label"]: p["value"] for p in preview.json()["points"]}
    assert points["2024"] >= 10.5 and points["2025"] >= 4.5
    assert list(points) == sorted(points)
    assert {2024, 2025} <= set(preview.json()["available_years"])


def test_pm_chart_data_is_limited_to_visible_projects(api_client, db_session):
    everyone = api_client.post("/api/performance/charts/preview", json=CONFIG, headers=_h(CHEFE)).json()
    own = api_client.post("/api/performance/charts/preview", json=CONFIG, headers=_h(PM_UM)).json()
    assert own["project_count"] < everyone["project_count"]


@pytest.mark.parametrize(
    "patch", [{"chart_type": "radar"}, {"metric": "euros"}, {"group_by": "cliente"}, {"filters": {"desconhecido": 1}}]
)
def test_invalid_chart_configs_are_rejected(api_client, patch):
    response = api_client.post("/api/performance/charts/preview", json={**CONFIG, **patch}, headers=_h(CHEFE))
    assert response.status_code == 422


def test_cumulative_since_first_year_fills_gaps_until_current_year(api_client, db_session):
    projects = db_session.query(Project).filter(Project.deleted_at.is_(None)).all()
    for project in projects:
        project.work_end_date = None
        project.work_start_date = None
    projects[0].work_end_date = dt.date(2019, 5, 1)
    projects[0].power_kwp = 10.0
    projects[1].work_end_date = dt.date(2021, 5, 1)
    projects[1].power_kwp = 5.0
    db_session.flush()

    response = api_client.post(
        "/api/performance/charts/preview",
        json={"chart_type": "line", "metric": "kwp", "group_by": "construction_year", "filters": {"active": "all", "cumulative": True}},
        headers=_h(CHEFE),
    )
    assert response.status_code == 200, response.text
    points = response.json()["points"]
    values = {p["label"]: p["value"] for p in points}
    assert points[0]["label"] == "2019"
    assert points[-1]["label"] == str(dt.date.today().year)
    assert (values["2019"], values["2020"], values["2021"]) == (10.0, 10.0, 15.0)
    assert values[str(dt.date.today().year)] == 15.0
    assert "Sem ano" not in values
