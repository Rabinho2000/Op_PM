"""Cores globais de PMs e instaladores: quem as vê, quem as muda, repor."""
from __future__ import annotations

import uuid

import pytest

from app.db import engine
from app.models.entity_color import EntityColor
from app.models.installer import Installer
from app.models.people import Person
from tests.test_installer_access_auxiliary_privacy import _headers as external_headers
from tests.test_installer_access_auxiliary_privacy import _setup_external_scope

ADMIN = {"X-Dev-User-Email": "admin.sintetico@example.invalid"}
CHEFE = {"X-Dev-User-Email": "chefe.sintetico@example.invalid"}
PM = {"X-Dev-User-Email": "pm.um.sintetico@example.invalid"}


@pytest.fixture()
def pm(db_session) -> Person:
    return db_session.query(Person).filter(Person.email == "pm.um.sintetico@example.invalid").one()


@pytest.fixture()
def installer(db_session) -> Installer:
    row = Installer(name="Instalador Sintético Cores", name_key="instalador sintetico cores")
    db_session.add(row)
    db_session.commit()
    return row


def test_chefe_defines_and_everyone_sees_the_same_colour(api_client, pm, installer):
    saved = api_client.put(f"/api/entity-colors/person/{pm.id}", json={"background": "#1D4ED8"}, headers=CHEFE)
    assert saved.status_code == 200, saved.text
    assert saved.json() == {
        "kind": "person", "id": str(pm.id), "name": pm.display_name,
        "background": "#1d4ed8", "text": None, "border": None,
    }
    body = {"background": "#facc15", "text": "#111111", "border": "#a16207"}
    assert api_client.put(f"/api/entity-colors/installer/{installer.id}", json=body, headers=CHEFE).status_code == 200

    for headers in (CHEFE, PM, ADMIN):
        rows = {row["id"]: row for row in api_client.get("/api/entity-colors", headers=headers).json()}
        assert rows[str(pm.id)]["background"] == "#1d4ed8"
        assert {key: rows[str(installer.id)][key] for key in body} == body


def test_saving_again_replaces_and_reset_removes(api_client, db_session, pm):
    path = f"/api/entity-colors/person/{pm.id}"
    api_client.put(path, json={"background": "#1d4ed8", "text": "#ffffff"}, headers=ADMIN)
    again = api_client.put(path, json={"background": "#db2777"}, headers=ADMIN)
    assert again.json()["text"] is None
    assert db_session.query(EntityColor).filter(EntityColor.person_id == pm.id).count() == 1

    assert api_client.delete(path, headers=ADMIN).status_code == 204
    assert api_client.get("/api/entity-colors", headers=ADMIN).json() == []
    # Repor o que já é original não é erro.
    assert api_client.delete(path, headers=ADMIN).status_code == 204


def test_only_authorised_people_change_colours(api_client, pm, installer):
    for path in (f"person/{pm.id}", f"installer/{installer.id}"):
        assert api_client.put(f"/api/entity-colors/{path}", json={"background": "#1d4ed8"}, headers=PM).status_code == 403
        assert api_client.delete(f"/api/entity-colors/{path}", headers=PM).status_code == 403
    assert api_client.get("/api/entity-colors/targets", headers=PM).status_code == 403
    assert api_client.get("/api/entity-colors").status_code == 401
    assert api_client.get("/api/entity-colors", headers=ADMIN).json() == []


def test_unknown_targets_and_bad_values(api_client, pm):
    missing = uuid.uuid4()
    for kind in ("person", "installer"):
        assert api_client.put(f"/api/entity-colors/{kind}/{missing}", json={"background": "#1d4ed8"}, headers=CHEFE).status_code == 404
    path = f"/api/entity-colors/person/{pm.id}"
    for body in ({}, {"background": "azul"}, {"background": "#abc"}, {"background": "#1d4ed8", "text": "x"}, {"background": "#1d4ed8", "size": 1}):
        assert api_client.put(path, json=body, headers=CHEFE).status_code == 422, body
    assert api_client.put(f"/api/entity-colors/team/{pm.id}", json={"background": "#1d4ed8"}, headers=CHEFE).status_code == 422


def test_targets_list_pms_and_installers(api_client, pm, installer):
    rows = api_client.get("/api/entity-colors/targets", headers=CHEFE).json()
    assert {"kind": "person", "id": str(pm.id), "name": pm.display_name, "is_active": True} in rows
    assert {"kind": "installer", "id": str(installer.id), "name": installer.name, "is_active": True} in rows


def test_external_installer_only_gets_own_installer(api_client, db_session, pm, installer):
    own = _setup_external_scope(db_session)["alpha"].id
    api_client.put(f"/api/entity-colors/person/{pm.id}", json={"background": "#1d4ed8"}, headers=ADMIN)
    api_client.put(f"/api/entity-colors/installer/{installer.id}", json={"background": "#db2777"}, headers=ADMIN)
    assert api_client.get("/api/entity-colors", headers=external_headers()).json() == []

    api_client.put(f"/api/entity-colors/installer/{own}", json={"background": "#0f766e"}, headers=ADMIN)
    rows = api_client.get("/api/entity-colors", headers=external_headers()).json()
    assert [row["id"] for row in rows] == [str(own)]
    denied = api_client.put(f"/api/entity-colors/installer/{own}", json={"background": "#000000"}, headers=external_headers())
    assert denied.status_code in (403, 404)


@pytest.mark.skipif(engine.dialect.name == "sqlite", reason="o SQLite de testes não aplica ON DELETE CASCADE")
def test_deleting_the_installer_removes_the_colour(api_client, db_session, installer):
    api_client.put(f"/api/entity-colors/installer/{installer.id}", json={"background": "#0f766e"}, headers=ADMIN)
    db_session.delete(installer)
    db_session.commit()
    assert db_session.query(EntityColor).count() == 0
