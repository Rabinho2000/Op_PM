"""Layout FV: a ferramenta vem de um ficheiro privado e os layouts ficam por obra."""
from __future__ import annotations

import uuid

import pytest

from app.models.project import Project

PM = {"X-Dev-User-Email": "pm.um.sintetico@example.invalid"}
CHEFE = {"X-Dev-User-Email": "chefe.sintetico@example.invalid"}
IMG = "data:image/jpeg;base64,/9j/4AAQSkZJRg=="
IMG2 = "data:image/jpeg;base64,/9j/BBBBBBBB=="


@pytest.fixture()
def projects(api_client, db_session):
    """Uma obra do PM um e outra sem PM (o PM um não a vê)."""
    pm_person = api_client.get("/me", headers=PM).json()["person_id"]
    own = Project(name="Obra Layout Sintética", pm_person_id=uuid.UUID(pm_person))
    other = Project(name="Obra de Outro PM Sintética")
    db_session.add_all([own, other])
    db_session.flush()
    return own, other


def _record(**changes):
    rec = {"id": "p1", "name": "Cobertura A", "updated": 1764400000000, "state": '{"areas":[]}',
           "img": IMG, "thumb": IMG, "mods": 24, "kwp": 13.92, "futuro": {"x": 1}}
    rec.update(changes)
    return rec


def test_tool_unavailable_without_file(api_client):
    from app.config import Settings, get_settings
    from app.main import app

    app.dependency_overrides[get_settings] = lambda: Settings(PV_LAYOUT_TOOL_FILE="")
    try:
        res = api_client.get("/api/pv-layout-tool", headers=PM)
    finally:
        app.dependency_overrides.pop(get_settings, None)
    assert res.status_code == 503


def test_tool_served_from_private_file(api_client, tmp_path):
    from app.config import Settings, get_settings
    from app.main import app

    html = "<!doctype html><title>Solcor PV Layout</title>"
    path = tmp_path / "pv.html"
    path.write_text(html, encoding="utf-8")
    app.dependency_overrides[get_settings] = lambda: Settings(PV_LAYOUT_TOOL_FILE=str(path))
    try:
        res = api_client.get("/api/pv-layout-tool", headers=PM)
    finally:
        app.dependency_overrides.pop(get_settings, None)
    assert res.status_code == 200
    body = res.json()
    assert body["html"] == html and body["version"].startswith("pv-layout@") and len(body["sha256"]) == 64
    assert res.headers["cache-control"] == "private, no-store"


def test_save_and_reload_layout(api_client, projects):
    own, _ = projects
    base = f"/api/projects/{own.id}/pv-layout"
    empty = api_client.get(base, headers=PM).json()
    assert empty["can_edit"] is True and empty["storage"] == {} and empty["records"] == []

    assert api_client.put(f"{base}/storage", json={"storage": {"solcor-fv-state-v2": '{"pid":"p1"}'}}, headers=PM).status_code == 204
    put = api_client.put(f"{base}/records/p1", json={"record": _record()}, headers=PM)
    assert put.status_code == 200, put.text

    got = api_client.get(base, headers=PM).json()
    assert got["storage"] == {"solcor-fv-state-v2": '{"pid":"p1"}'}
    assert got["records"] == [_record()]

    # Gravar sem reenviar a imagem mantém a que já lá estava.
    api_client.put(f"{base}/records/p1", json={"record": _record(img=None, mods=30), "keep_image": True}, headers=PM)
    rec = api_client.get(base, headers=PM).json()["records"][0]
    assert rec["img"] == IMG and rec["mods"] == 30
    api_client.put(f"{base}/records/p1", json={"record": _record(img=IMG2)}, headers=PM)
    assert api_client.get(base, headers=PM).json()["records"][0]["img"] == IMG2

    listing = api_client.get("/api/pv-layouts", headers=PM).json()
    assert [(i["project_name"], i["layouts"], i["modules"]) for i in listing] == [("Obra Layout Sintética", 1, 24)]

    assert api_client.delete(f"{base}/records/p1", headers=PM).status_code == 204
    assert api_client.get(base, headers=PM).json()["records"] == []


def test_scope_and_read_only(api_client, projects):
    own, other = projects
    assert api_client.get(f"/api/projects/{other.id}/pv-layout", headers=PM).status_code == 404
    assert api_client.put(f"/api/projects/{other.id}/pv-layout/records/p1", json={"record": _record()}, headers=PM).status_code == 404
    # O Chefe vê e edita qualquer obra.
    assert api_client.get(f"/api/projects/{other.id}/pv-layout", headers=CHEFE).json()["can_edit"] is True
    api_client.put(f"/api/projects/{own.id}/pv-layout/records/p1", json={"record": _record()}, headers=CHEFE)
    assert api_client.get("/api/pv-layouts", headers=PM).json()[0]["project_name"] == "Obra Layout Sintética"


def test_rejects_bad_input(api_client, projects):
    own, _ = projects
    base = f"/api/projects/{own.id}/pv-layout"
    assert api_client.put(f"{base}/storage", json={"storage": {"outra-chave": "x"}}, headers=PM).status_code == 422
    assert api_client.put(f"{base}/records/p%20x", json={"record": _record(id="p x")}, headers=PM).status_code == 422
    assert api_client.put(f"{base}/records/p1", json={"record": _record(id="p2")}, headers=PM).status_code == 422
    assert api_client.put(f"{base}/records/p1", json={"record": _record(img="javascript:alert(1)")}, headers=PM).status_code == 422
    big = "data:image/jpeg;base64," + "A" * (21 * 1024 * 1024)
    assert api_client.put(f"{base}/records/p1", json={"record": _record(img=big)}, headers=PM).status_code == 413


def test_requires_login(api_client, projects):
    own, _ = projects
    assert api_client.get(f"/api/projects/{own.id}/pv-layout").status_code in (401, 403)
    assert api_client.get("/api/pv-layout-tool").status_code in (401, 403)
