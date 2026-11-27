"""Comunicação com a cloud: 4G (nº e operadora) ou Wi-Fi (rede e palavra-passe
cifrada). A palavra-passe nunca aparece em leituras nem no histórico; ver exige
`project.credentials.reveal`. Chaves Fernet geradas em tmp_path.
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest
from cryptography.fernet import Fernet

from app.config import Settings
from app.models.project import Project
from app.models.project_data import ProjectCommunicationData, ProjectDataHistory

PM = "pm.um.sintetico@example.invalid"
COMERCIAL = "comercial.sintetico@example.invalid"
WIFI_PASSWORD = "Wifi-Segredo-5521-unico"


def _headers(email: str) -> dict:
    return {"X-Dev-User-Email": email}


def _own_project(db):
    return db.query(Project).filter(Project.name == "Instalação Sintética de Demonstração").one()


@pytest.fixture()
def key_file(tmp_path: Path) -> Path:
    path = tmp_path / "secrets.key"
    path.write_text(Fernet.generate_key().decode("ascii") + "\n", encoding="utf-8")
    return path


@pytest.fixture()
def client(key_file, make_api_client):
    return make_api_client(Settings(app_env="test", auth_enabled=False, oppm_secrets_key_file=str(key_file)))


def test_choose_4g_with_number_and_operator(db_session, client):
    project = _own_project(db_session)
    resp = client.patch(
        f"/api/projects/{project.id}/communication-data",
        json={"connection_type": "4g", "mobile_phone_number": "910000009", "mobile_operator": "Operador Sintético"},
        headers=_headers(PM),
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert (body["connection_type"], body["mobile_phone_number"], body["mobile_operator"]) == (
        "4g",
        "910000009",
        "Operador Sintético",
    )
    assert body["has_wifi_password"] is False
    bad = client.patch(
        f"/api/projects/{project.id}/communication-data", json={"connection_type": "satelite"}, headers=_headers(PM)
    )
    assert bad.status_code == 422


def test_wifi_password_encrypted_hidden_and_revealed(db_session, client, key_file):
    project = _own_project(db_session)
    base = f"/api/projects/{project.id}/communication-data"
    client.patch(base, json={"connection_type": "wifi", "wifi_ssid": "Rede-Sintetica"}, headers=_headers(PM))
    saved = client.put(f"{base}/wifi-password", json={"password": WIFI_PASSWORD}, headers=_headers(PM))
    assert saved.status_code == 200, saved.text
    assert saved.json()["has_wifi_password"] is True
    assert WIFI_PASSWORD not in saved.text

    row = db_session.query(ProjectCommunicationData).filter_by(project_id=project.id).one()
    db_session.refresh(row)
    assert WIFI_PASSWORD not in row.wifi_password_encrypted
    fernet = Fernet(key_file.read_text(encoding="utf-8").strip().encode("ascii"))
    assert fernet.decrypt(row.wifi_password_encrypted.encode("ascii")).decode() == WIFI_PASSWORD

    read = client.get(base, headers=_headers(PM))
    assert read.json()["wifi_ssid"] == "Rede-Sintetica"
    assert WIFI_PASSWORD not in read.text

    revealed = client.post(f"{base}/wifi-password/reveal", headers=_headers(PM))
    assert revealed.status_code == 200, revealed.text
    assert revealed.json() == {"password": WIFI_PASSWORD}
    assert revealed.headers["cache-control"] == "no-store"

    history = db_session.query(ProjectDataHistory).filter(ProjectDataHistory.project_id == project.id).all()
    dump = json.dumps([[h.field_name, h.old_value, h.new_value, h.note] for h in history], ensure_ascii=False)
    assert WIFI_PASSWORD not in dump
    assert "wifi_password_revealed" in dump

    removed = client.put(f"{base}/wifi-password", json={"password": None}, headers=_headers(PM))
    assert removed.json()["has_wifi_password"] is False
    assert client.post(f"{base}/wifi-password/reveal", headers=_headers(PM)).status_code == 409


def test_wifi_password_needs_credential_permissions(db_session, client):
    project = _own_project(db_session)
    base = f"/api/projects/{project.id}/communication-data"
    denied = client.put(f"{base}/wifi-password", json={"password": WIFI_PASSWORD}, headers=_headers(COMERCIAL))
    assert denied.status_code in (403, 404)
    assert WIFI_PASSWORD not in denied.text


def test_wifi_password_without_key_fails_closed(db_session, make_api_client):
    client = make_api_client(Settings(app_env="test", auth_enabled=False, oppm_secrets_key_file=""))
    project = _own_project(db_session)
    resp = client.put(
        f"/api/projects/{project.id}/communication-data/wifi-password",
        json={"password": WIFI_PASSWORD},
        headers=_headers(PM),
    )
    assert resp.status_code == 503
    row = db_session.query(ProjectCommunicationData).filter_by(project_id=project.id).one_or_none()
    assert row is None or row.wifi_password_encrypted is None


def test_wifi_password_422_does_not_echo(db_session, client):
    project = _own_project(db_session)
    resp = client.put(
        f"/api/projects/{project.id}/communication-data/wifi-password",
        json={"password": WIFI_PASSWORD, "extra": WIFI_PASSWORD},
        headers=_headers(PM),
    )
    assert resp.status_code == 422
    assert WIFI_PASSWORD not in resp.text
