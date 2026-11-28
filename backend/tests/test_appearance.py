"""Aparência pessoal: cada pessoa guarda e lê só a sua."""
from __future__ import annotations

CHEFE = {"X-Dev-User-Email": "chefe.sintetico@example.invalid"}
PM = {"X-Dev-User-Email": "pm.um.sintetico@example.invalid"}


def test_defaults_then_save_and_read_back(api_client):
    first = api_client.get("/api/me/appearance", headers=PM)
    assert first.status_code == 200
    assert first.json()["saved"] is False and first.json()["layout"] == "atual"

    body = {
        "mode": "dark",
        "palette": "ardosia",
        "layout": "compacta",
        "font": "ibm_plex",
        "text_size": "grande",
        "primary_color": "#C2410C",
        "structure_color": "#1e293b",
    }
    saved = api_client.put("/api/me/appearance", json=body, headers=PM)
    assert saved.status_code == 200, saved.text
    again = api_client.get("/api/me/appearance", headers=PM).json()
    assert again["saved"] is True
    assert {k: again[k] for k in body} == body


def test_each_person_has_their_own(api_client):
    api_client.put("/api/me/appearance", json={"layout": "topo"}, headers=PM)
    assert api_client.get("/api/me/appearance", headers=CHEFE).json()["layout"] == "atual"
    assert api_client.get("/api/me/appearance", headers=PM).json()["layout"] == "topo"


def test_invalid_values_are_refused(api_client):
    assert api_client.put("/api/me/appearance", json={"primary_color": "red"}, headers=PM).status_code == 422
    assert api_client.put("/api/me/appearance", json={"font": "comic"}, headers=PM).status_code == 422
    assert api_client.put("/api/me/appearance", json={"other": 1}, headers=PM).status_code == 422


def test_reset_goes_back_to_defaults(api_client):
    api_client.put("/api/me/appearance", json={"font": "manrope"}, headers=PM)
    assert api_client.delete("/api/me/appearance", headers=PM).status_code == 204
    assert api_client.get("/api/me/appearance", headers=PM).json()["saved"] is False


def test_needs_a_session(api_client):
    assert api_client.get("/api/me/appearance").status_code == 401
