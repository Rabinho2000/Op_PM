"""Aparência pessoal: cada pessoa guarda e lê só a sua."""
from __future__ import annotations

import json

from app.models.appearance import UserAppearancePreference
from app.models.identity import User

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


ELEMENTS = [
    "secondary", "page", "sidebar", "topbar", "card", "table_head", "table",
    "button", "text", "text_muted", "border", "active", "hover",
]


def _theme(index: int) -> dict:
    return {"id": f"tema-{index}", "name": f"Tema {index}", "palette": "areia", "font": "lato"}


def test_element_colours_fonts_and_themes_round_trip(api_client):
    light = {key: f"#0000{index:02x}" for index, key in enumerate(ELEMENTS)}
    body = {
        "font": "source_sans",
        "heading_font": "merriweather",
        "colors": {"light": light, "dark": {"page": "#101010"}},
        "custom_themes": [_theme(1) | {"colors": {"light": {"card": "#fff7ed"}}}],
    }
    assert api_client.put("/api/me/appearance", json=body, headers=PM).status_code == 200
    again = api_client.get("/api/me/appearance", headers=PM).json()
    assert (again["font"], again["heading_font"]) == ("source_sans", "merriweather")
    assert again["colors"]["light"] == light
    assert again["colors"]["dark"]["page"] == "#101010" and again["colors"]["dark"]["card"] is None
    assert again["custom_themes"][0]["name"] == "Tema 1"
    assert again["custom_themes"][0]["colors"]["light"]["card"] == "#fff7ed"
    # As outras contas continuam com a aparência original.
    assert api_client.get("/api/me/appearance", headers=CHEFE).json()["saved"] is False


def test_preferences_saved_before_this_version_still_open(api_client, db_session):
    user = db_session.query(User).filter(User.email == PM["X-Dev-User-Email"]).one()
    old = {
        "mode": "dark", "palette": "verde", "layout": "topo", "font": "manrope",
        "text_size": "normal", "primary_color": "#1d4ed8", "structure_color": None,
    }
    db_session.add(UserAppearancePreference(user_id=user.id, settings=json.dumps(old)))
    db_session.commit()
    read = api_client.get("/api/me/appearance", headers=PM).json()
    assert {key: read[key] for key in old} == old
    assert read["heading_font"] == "igual" and read["custom_themes"] == []


def test_theme_limits(api_client):
    def status(themes):
        return api_client.put("/api/me/appearance", json={"custom_themes": themes}, headers=PM).status_code

    assert status([_theme(i) for i in range(12)]) == 200
    assert status([_theme(i) for i in range(13)]) == 422
    assert status([_theme(1), _theme(1)]) == 422
    assert status([_theme(1) | {"name": "   "}]) == 422
    assert api_client.put("/api/me/appearance", json={"colors": {"light": {"logo": "#000000"}}}, headers=PM).status_code == 422
    assert api_client.put("/api/me/appearance", json={"colors": {"light": {"page": "white"}}}, headers=PM).status_code == 422
