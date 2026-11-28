"""Página "Credenciais": acessos às aplicações da empresa, introduzidos à mão.

A password é cifrada, nunca aparece em leituras nem no histórico, e ver uma
password fica registado. Chefe/Admin editam; PM vê; Comercial não acede.
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest
from cryptography.fernet import Fernet

from app.config import Settings
from app.models.app_credential import AppCredential, AppCredentialHistory

CHEFE = {"X-Dev-User-Email": "chefe.sintetico@example.invalid"}
PM = {"X-Dev-User-Email": "pm.um.sintetico@example.invalid"}
COMERCIAL = {"X-Dev-User-Email": "comercial.sintetico@example.invalid"}
SECRET = "Senha-Aplicacao-8841-unica"
BASE = "/api/app-credentials"


@pytest.fixture()
def key_file(tmp_path: Path) -> Path:
    path = tmp_path / "secrets.key"
    path.write_text(Fernet.generate_key().decode("ascii") + "\n", encoding="utf-8")
    return path


@pytest.fixture()
def client(key_file, make_api_client):
    return make_api_client(Settings(app_env="test", auth_enabled=False, oppm_secrets_key_file=str(key_file)))


def _create(client, **extra):
    body = {"name": "Portal Sintético", "url": "portal.example.invalid/login", "username": "operacoes", "password": SECRET}
    body.update(extra)
    resp = client.post(BASE, json=body, headers=CHEFE)
    assert resp.status_code == 201, resp.text
    return resp.json()


def test_create_list_and_reveal_without_leaking_the_password(db_session, client):
    created = _create(client, notes="Conta partilhada da equipa")
    assert created["has_password"] is True
    assert created["url"] == "https://portal.example.invalid/login"
    assert created["updated_by_name"] == "Chefe Sintético"
    assert SECRET not in json.dumps(created)

    stored = db_session.get(AppCredential, created["id"])
    assert stored.password_encrypted and SECRET not in stored.password_encrypted

    listing = client.get(BASE, headers=PM)
    assert listing.status_code == 200
    assert [c["name"] for c in listing.json()] == ["Portal Sintético"]
    assert SECRET not in listing.text

    revealed = client.post(f"{BASE}/{created['id']}/reveal", headers=PM)
    assert revealed.status_code == 200
    assert revealed.json()["password"] == SECRET
    assert revealed.headers["cache-control"] == "no-store"

    history = client.get(f"{BASE}/{created['id']}/history", headers=CHEFE).json()
    assert {"created", "revealed"} <= {h["action"] for h in history}
    assert SECRET not in json.dumps(history)
    rows = db_session.query(AppCredentialHistory).filter_by(credential_id=stored.id).all()
    assert all(SECRET not in (r.detail or "") for r in rows)


def test_edit_change_and_remove_password_then_delete(db_session, client):
    created = _create(client)
    cid = created["id"]
    resp = client.patch(f"{BASE}/{cid}", json={"username": "novo.utilizador", "password": "Outra-9932"}, headers=CHEFE)
    assert resp.status_code == 200, resp.text
    assert resp.json()["username"] == "novo.utilizador"
    assert client.post(f"{BASE}/{cid}/reveal", headers=CHEFE).json()["password"] == "Outra-9932"

    resp = client.patch(f"{BASE}/{cid}", json={"password": ""}, headers=CHEFE)
    assert resp.json()["has_password"] is False
    assert client.post(f"{BASE}/{cid}/reveal", headers=CHEFE).status_code == 409

    actions = {h["action"] for h in client.get(f"{BASE}/{cid}/history", headers=CHEFE).json()}
    assert {"created", "updated", "password_changed", "password_removed"} <= actions

    assert client.delete(f"{BASE}/{cid}", headers=CHEFE).status_code == 204
    assert client.get(BASE, headers=CHEFE).json() == []
    db_session.expire_all()
    assert db_session.get(AppCredential, cid).password_encrypted is None


def test_permissions_by_role(client):
    created = _create(client)
    cid = created["id"]
    assert client.post(BASE, json={"name": "X"}, headers=PM).status_code == 403
    assert client.patch(f"{BASE}/{cid}", json={"name": "Y"}, headers=PM).status_code == 403
    assert client.delete(f"{BASE}/{cid}", headers=PM).status_code == 403
    assert client.get(f"{BASE}/{cid}/history", headers=PM).status_code == 403
    assert client.get(BASE, headers=COMERCIAL).status_code == 403
    assert client.post(f"{BASE}/{cid}/reveal", headers=COMERCIAL).status_code == 403


def test_rejects_non_web_addresses_and_does_not_echo_the_body(client):
    bad = client.post(BASE, json={"name": "Mau", "url": "javascript:alert(1)", "password": SECRET}, headers=CHEFE)
    assert bad.status_code == 422
    assert SECRET not in bad.text
    ok = _create(client, name="Com porta", url="servidor.example.invalid:8443/x")
    assert ok["url"] == "https://servidor.example.invalid:8443/x"


def test_without_encryption_key_nothing_is_saved(db_session, make_api_client):
    client = make_api_client(Settings(app_env="test", auth_enabled=False, oppm_secrets_key_file=""))
    resp = client.post(BASE, json={"name": "Sem chave", "password": SECRET}, headers=CHEFE)
    assert resp.status_code == 503
    assert db_session.query(AppCredential).filter_by(name="Sem chave").count() == 0
    # Sem password não é preciso chave.
    assert client.post(BASE, json={"name": "Só utilizador", "username": "u"}, headers=CHEFE).status_code == 201
