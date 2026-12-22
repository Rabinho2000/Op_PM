"""Painel de Metas editável: disposição partilhada (Chefe/Administrador editam)."""
from __future__ import annotations

CHEFE = {"X-Dev-User-Email": "chefe.sintetico@example.invalid"}
PM = {"X-Dev-User-Email": "pm.um.sintetico@example.invalid"}


def test_layout_is_shared_and_only_managers_edit_it(api_client):
    assert api_client.get("/api/performance/dashboard", headers=CHEFE).json() == {"widgets": None}

    chart = api_client.post(
        "/api/performance/charts",
        json={
            "title": "Obras por estado",
            "chart_type": "pie",
            "metric": "projects",
            "group_by": "lifecycle_status",
            "filters": {"lifecycle_statuses": [], "construction_years": [], "installer_ids": [], "pm_person_ids": [], "active": "active"},
        },
        headers=CHEFE,
    ).json()
    layout = {
        "widgets": [
            {"id": "kwp", "kind": "kwp_cumulative", "width": 4, "height": "l", "settings": {"metric": "installations"}},
            {"id": "c1", "kind": "goal_chart", "chart_id": chart["id"], "width": 2, "height": "m"},
            {"id": "p", "kind": "portfolio", "width": 2, "height": "s", "height_px": 430},
        ]
    }
    assert api_client.put("/api/performance/dashboard", json=layout, headers=PM).status_code == 403
    saved = api_client.put("/api/performance/dashboard", json=layout, headers=CHEFE)
    assert saved.status_code == 200, saved.text

    seen_by_pm = api_client.get("/api/performance/dashboard", headers=PM).json()["widgets"]
    assert [(w["id"], w["width"], w["height"]) for w in seen_by_pm] == [("kwp", 4, "l"), ("c1", 2, "m"), ("p", 2, "s")]
    assert seen_by_pm[0]["settings"] == {"metric": "installations"}
    assert seen_by_pm[2]["height_px"] == 430

    assert api_client.delete("/api/performance/dashboard", headers=CHEFE).json() == {"widgets": None}


def test_layout_validation(api_client):
    bad_width = {"widgets": [{"id": "a", "kind": "portfolio", "width": 5}]}
    assert api_client.put("/api/performance/dashboard", json=bad_width, headers=CHEFE).status_code == 422
    too_small = {"widgets": [{"id": "a", "kind": "portfolio", "height_px": 40}]}
    assert api_client.put("/api/performance/dashboard", json=too_small, headers=CHEFE).status_code == 422
    duplicated = {"widgets": [{"id": "a", "kind": "portfolio"}, {"id": "a", "kind": "yearly"}]}
    assert api_client.put("/api/performance/dashboard", json=duplicated, headers=CHEFE).status_code == 422
    chart_without_id = {"widgets": [{"id": "a", "kind": "goal_chart"}]}
    assert api_client.put("/api/performance/dashboard", json=chart_without_id, headers=CHEFE).status_code == 422
    unknown_chart = {
        "widgets": [{"id": "a", "kind": "goal_chart", "chart_id": "00000000-0000-0000-0000-000000000001"}]
    }
    assert api_client.put("/api/performance/dashboard", json=unknown_chart, headers=CHEFE).status_code == 422
