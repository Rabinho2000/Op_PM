"""Conector MCP: as mesmas ferramentas do assistente, com o âmbito e a auditoria do Op_PM.

O login Microsoft real só se testa com o Entra; aqui testa-se o resto: a
revalidação do token Microsoft (modo mock), o modo de desenvolvimento, as
ferramentas pelo protocolo MCP (cliente em memória) e a montagem do proxy OAuth."""
from __future__ import annotations

import json
import uuid
from contextlib import contextmanager

import anyio
import pytest
from fastmcp import Client
from fastmcp.exceptions import ToolError
from starlette.testclient import TestClient

from app import mcp_server
from app.config import Settings
from app.models.ai import AiAuditLog
from app.models.identity import User
from app.models.project import Project
from app.services import assistant
from app.utils.email import normalize_email
from tests.entra_mock import issue_mock_token

PM_EMAIL = "pm.um.sintetico@example.invalid"
FIN_EMAIL = "financeiro.sintetico@example.invalid"


def _user(db, email):
    from sqlalchemy import func

    return db.query(User).filter(func.lower(User.email) == normalize_email(email)).one()


@pytest.fixture()
def seeded(api_client, db_session):
    api_client.get("/me", headers={"X-Dev-User-Email": PM_EMAIL})
    pm = _user(db_session, PM_EMAIL)
    own = Project(name="Obra MCP Sintética", client_name="Cliente MCP Sintético", pm_person_id=pm.person_id)
    other = Project(name="Obra Alheia MCP Sintética")
    db_session.add_all([own, other])
    db_session.flush()
    return own, other


def _server(db_session, email, **settings_kwargs):
    @contextmanager
    def session():
        yield db_session

    settings = Settings(APP_ENV="test", MCP_REQUESTS_PER_HOUR=settings_kwargs.pop("limit", 300), **settings_kwargs)
    return mcp_server.build_mcp(settings, session_factory=session, resolve_user=lambda db, s: _user(db, email))


def _call(server, name, args=None):
    async def go():
        async with Client(server) as client:
            return await client.call_tool(name, args or {})

    return anyio.run(go)


def test_lists_read_only_tools(db_session, seeded):
    async def go():
        async with Client(_server(db_session, PM_EMAIL)) as client:
            return await client.list_tools()

    tools = {t.name: t for t in anyio.run(go)}
    assert set(tools) == {"quem_sou_eu", "procurar_obras", "ver_obra", "listar_tarefas", "ver_planeamento", "listar_pedidos_material"}
    assert all(t.annotations.read_only_hint for t in tools.values())


def test_tools_respect_scope_and_are_audited(db_session, seeded):
    own, other = seeded
    server = _server(db_session, PM_EMAIL)
    who = _call(server, "quem_sou_eu").data
    assert who["email"] == PM_EMAIL
    found = _call(server, "procurar_obras", {"texto": "MCP"}).data
    assert [o["nome"] for o in found["obras"]] == ["Obra MCP Sintética"]
    detail = _call(server, "ver_obra", {"obra_id": str(own.id)}).data
    assert detail["cliente"] == "Cliente MCP Sintético"
    hidden = _call(server, "ver_obra", {"obra_id": str(other.id)}).data
    assert "sem permissão" in hidden["erro"].lower()

    tools = {row.tool_name for row in db_session.query(AiAuditLog).filter(AiAuditLog.tool_name.like("mcp.%"))}
    assert {"mcp.quem_sou_eu", "mcp.procurar_obras", "mcp.ver_obra"} <= tools


def test_tool_errors_and_limits(db_session, seeded):
    with pytest.raises(ToolError, match="62 dias"):
        _call(_server(db_session, PM_EMAIL), "ver_planeamento", {"desde": "2026-01-01", "ate": "2026-12-31"})
    with pytest.raises(ToolError, match="permissão"):
        _call(_server(db_session, FIN_EMAIL), "quem_sou_eu")
    limited = _server(db_session, PM_EMAIL, limit=1)
    _call(limited, "quem_sou_eu")
    with pytest.raises(ToolError, match="limite"):
        _call(limited, "quem_sou_eu")


def test_dev_header_only_without_auth(db_session, seeded):
    dev = Settings(APP_ENV="test", AUTH_ENABLED="false")
    assert mcp_server.user_from_dev_header(db_session, dev, {"x-dev-user-email": PM_EMAIL}).email == PM_EMAIL
    with pytest.raises(mcp_server.McpAccessError):
        mcp_server.user_from_dev_header(db_session, dev, {})
    with pytest.raises(mcp_server.McpAccessError):
        mcp_server.user_from_dev_header(db_session, Settings(APP_ENV="test", AUTH_ENABLED="true"), {"x-dev-user-email": PM_EMAIL})


def test_microsoft_token_is_revalidated_by_op_pm(db_session, seeded):
    settings = Settings(APP_ENV="test", AUTH_ENABLED="true", ENTRA_VALIDATION_MODE="mock", ENTRA_JIT_LINK_BY_EMAIL="true")
    pm = _user(db_session, PM_EMAIL)
    token = issue_mock_token(object_id=pm.entra_object_id or f"oid-{uuid.uuid4()}", email=PM_EMAIL)
    assert mcp_server.user_from_entra_token(db_session, settings, token).id == pm.id
    with pytest.raises(mcp_server.McpAccessError, match="inválida"):
        mcp_server.user_from_entra_token(db_session, settings, issue_mock_token(email=PM_EMAIL, scope=None))
    with pytest.raises(mcp_server.McpAccessError, match="provisionada"):
        mcp_server.user_from_entra_token(db_session, settings, issue_mock_token(object_id="oid-desconhecido", email="ninguem@example.invalid"))


def test_disabled_by_default():
    client = TestClient(mcp_server.create_app(Settings(APP_ENV="test", MCP_ENABLED="false")))
    res = client.post("/mcp", json={})
    assert res.status_code == 503 and "não está ligado" in res.json()["detail"]


def _prod_settings(tmp_path, **changes):
    secret = tmp_path / "entra-secret"
    secret.write_text("segredo-de-teste-do-cliente-entra\n", encoding="utf-8")
    key = tmp_path / "jwt-key"
    key.write_text("chave-de-assinatura-de-teste-0123456789abcdef\n", encoding="utf-8")
    values = dict(
        APP_ENV="test",
        AUTH_ENABLED="true",
        ENTRA_VALIDATION_MODE="mock",
        MCP_ENABLED="true",
        MCP_PUBLIC_URL="https://mcp.exemplo.invalid",
        ENTRA_TENANT_ID="00000000-0000-0000-0000-0000000000aa",
        ENTRA_CLIENT_ID="00000000-0000-0000-0000-0000000000bb",
        ENTRA_REQUIRED_SCOPE="access_as_user",
        MCP_ENTRA_CLIENT_SECRET_FILE=str(secret),
        MCP_JWT_SIGNING_KEY_FILE=str(key),
        MCP_OAUTH_STORE_DIR=str(tmp_path / "oauth"),
    )
    values.update(changes)
    return Settings(**values)


def test_production_app_requires_microsoft_login(tmp_path, monkeypatch):
    monkeypatch.delenv("FASTMCP_HOME", raising=False)
    app = mcp_server.create_app(_prod_settings(tmp_path))
    with TestClient(app) as client:
        meta = client.get("/.well-known/oauth-protected-resource/mcp")
        assert meta.status_code == 200
        body = meta.json()
        assert body["resource"].startswith("https://mcp.exemplo.invalid/mcp")
        assert body["authorization_servers"][0].startswith("https://mcp.exemplo.invalid")
        assert client.get("/.well-known/oauth-authorization-server").status_code == 200
        res = client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"}, headers={"Accept": "application/json, text/event-stream"})
        assert res.status_code == 401
        assert "Bearer" in res.headers.get("www-authenticate", "")


def test_production_config_is_checked(tmp_path):
    with pytest.raises(RuntimeError, match="MCP_PUBLIC_URL"):
        mcp_server.build_auth(_prod_settings(tmp_path, MCP_PUBLIC_URL=""))
    with pytest.raises(RuntimeError, match="https"):
        mcp_server.build_auth(_prod_settings(tmp_path, MCP_PUBLIC_URL="http://mcp.exemplo.invalid"))
    with pytest.raises(RuntimeError, match="só é permitido em local/test"):
        mcp_server.create_app(Settings(APP_ENV="test", MCP_ENABLED="true", AUTH_ENABLED="false").model_copy(update={"app_env": "production"}))


def test_assistant_results_are_valid_json_for_mcp(db_session, seeded):
    own, _ = seeded
    ctx_user = _user(db_session, PM_EMAIL)
    from app.security.permissions import load_auth_context

    output, is_error = assistant.execute_tool(db_session, load_auth_context(db_session, ctx_user), "ver_obra", {"obra_id": str(own.id)})
    assert not is_error and json.loads(output)["nome"] == "Obra MCP Sintética"
