"""Assistente Claude: ligado só com chave, ferramentas com o âmbito da pessoa, tudo auditado.

O cliente da Anthropic é substituído por um falso com respostas guionadas
(sem rede nem custos)."""
from __future__ import annotations

import json
import uuid
from types import SimpleNamespace

import anthropic
import httpx2
import pytest

from app.config import Settings, get_settings
from app.models.ai import AiAuditLog
from app.models.project import Project
from app.services import assistant

PM = {"X-Dev-User-Email": "pm.um.sintetico@example.invalid"}
CHEFE = {"X-Dev-User-Email": "chefe.sintetico@example.invalid"}
FINANCEIRO = {"X-Dev-User-Email": "financeiro.sintetico@example.invalid"}


def text(value):
    return SimpleNamespace(type="text", text=value)


def tool_use(name, args, block_id="tu_1"):
    return SimpleNamespace(type="tool_use", name=name, input=args, id=block_id)


def message(*blocks, stop_reason="end_turn"):
    return SimpleNamespace(content=list(blocks), stop_reason=stop_reason, usage=SimpleNamespace(input_tokens=10, output_tokens=5))


class FakeClient:
    def __init__(self, script):
        self.script = list(script)
        self.calls = []
        self.messages = self

    def stream(self, **kwargs):
        self.calls.append(json.loads(json.dumps(kwargs, default=lambda o: o.__dict__)))
        item = self.script.pop(0)
        client = self

        class _Stream:
            def __enter__(self):
                if isinstance(item, Exception):
                    raise item
                return self

            def __exit__(self, *exc):
                return False

            def get_final_message(self):
                return item

        _Stream.client = client
        return _Stream()


@pytest.fixture()
def enabled(api_client, monkeypatch, tmp_path):
    from app.main import app

    key = tmp_path / "chave"
    key.write_text("sk-ant-teste\n", encoding="utf-8")
    app.dependency_overrides[get_settings] = lambda: Settings(
        CLAUDE_ENABLED="true", CLAUDE_API_KEY_FILE=str(key), CLAUDE_REQUESTS_PER_HOUR=3, CLAUDE_MODEL="claude-opus-5-5"
    )
    assistant.rate_limiter.reset()
    holder = {}

    def use(script):
        holder["client"] = FakeClient(script)
        monkeypatch.setattr(assistant, "client_factory", lambda api_key: holder["client"])
        return holder["client"]

    yield use
    app.dependency_overrides.pop(get_settings, None)
    assistant.rate_limiter.reset()


@pytest.fixture()
def projects(api_client, db_session):
    pm_person = api_client.get("/me", headers=PM).json()["person_id"]
    own = Project(name="Obra Assistente Sintética", client_name="Cliente Alfa Sintético", pm_person_id=uuid.UUID(pm_person))
    other = Project(name="Obra Alheia Sintética", client_name="Cliente Beta Sintético")
    db_session.add_all([own, other])
    db_session.flush()
    return own, other


def ask(api_client, text_value, headers=PM, **extra):
    return api_client.post("/api/assistant/chat", json={"messages": [{"role": "user", "content": text_value}], **extra}, headers=headers)


def test_off_by_default(api_client):
    from app.main import app

    app.dependency_overrides[get_settings] = lambda: Settings(CLAUDE_ENABLED="false", CLAUDE_API_KEY="", CLAUDE_MODEL="claude-opus-5-5")
    try:
        status = api_client.get("/api/assistant/status", headers=PM).json()
        res = ask(api_client, "Olá")
    finally:
        app.dependency_overrides.pop(get_settings, None)
    assert status == {"enabled": False, "model": "claude-opus-5-5", "reason": "desligado"}
    assert res.status_code == 503 and "não está ligado" in res.json()["detail"]


def test_enabled_without_key_says_so(api_client, tmp_path):
    from app.main import app

    app.dependency_overrides[get_settings] = lambda: Settings(
        CLAUDE_ENABLED="true", CLAUDE_API_KEY="", CLAUDE_API_KEY_FILE=str(tmp_path / "falta")
    )
    try:
        assert api_client.get("/api/assistant/status", headers=PM).json()["reason"] == "sem_chave"
        assert ask(api_client, "Olá").status_code == 503
    finally:
        app.dependency_overrides.pop(get_settings, None)


def test_needs_permission(api_client, enabled):
    enabled([])
    assert api_client.get("/api/assistant/status", headers=FINANCEIRO).status_code == 403
    assert api_client.get("/api/assistant/status").status_code in (401, 403)


def test_answers_with_tools_in_the_persons_scope(api_client, enabled, projects, db_session):
    own, other = projects
    client = enabled(
        [
            message(text("Vou procurar."), tool_use("procurar_obras", {"texto": "Sintética"}), stop_reason="tool_use"),
            message(text("Tem a **Obra Assistente Sintética** em curso.")),
        ]
    )
    res = ask(api_client, "Que obras tenho?", project_id=str(own.id))
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["reply"] == "Tem a **Obra Assistente Sintética** em curso."
    assert body["tools"] == [{"name": "procurar_obras", "label": "Procurou obras"}]

    first = client.calls[0]
    assert first["model"] == "claude-opus-5-5"
    assert first["cache_control"] == {"type": "ephemeral"}
    assert "temperature" not in first
    context = first["messages"][-1]["content"][0]["text"]
    assert "Obra Assistente Sintética" in context and "Hoje é" in context
    # O resultado da ferramenta só traz a obra do próprio PM.
    tool_result = client.calls[1]["messages"][-1]["content"][0]
    assert tool_result["type"] == "tool_result" and tool_result["tool_use_id"] == "tu_1"
    assert "Obra Assistente Sintética" in tool_result["content"]
    assert "Obra Alheia Sintética" not in tool_result["content"]

    logs = db_session.query(AiAuditLog).filter(AiAuditLog.tool_name.like("assistente.%")).all()
    assert {log.tool_name for log in logs} == {"assistente.pergunta", "assistente.procurar_obras"}
    assert all(log.status == "executed" for log in logs)


def test_cannot_open_other_pm_project(api_client, enabled, projects):
    own, other = projects
    client = enabled(
        [
            message(tool_use("ver_obra", {"obra_id": str(other.id)}), stop_reason="tool_use"),
            message(text("Não encontrei essa obra.")),
        ]
    )
    assert ask(api_client, "Abre a obra alheia").status_code == 200
    result = client.calls[1]["messages"][-1]["content"][0]
    assert "sem permissão" in result["content"].lower() and "Cliente Beta" not in result["content"]


def test_tool_errors_go_back_to_claude(api_client, enabled):
    client = enabled(
        [
            message(tool_use("ver_planeamento", {"desde": "2026-01-01", "ate": "2026-12-31"}), stop_reason="tool_use"),
            message(text("O intervalo é grande demais.")),
        ]
    )
    assert ask(api_client, "Planeamento do ano").status_code == 200
    result = client.calls[1]["messages"][-1]["content"][0]
    assert result["is_error"] is True and "62 dias" in result["content"]


def test_rate_limit_and_bad_history(api_client, enabled):
    enabled([message(text("ok")) for _ in range(5)])
    for _ in range(3):
        assert ask(api_client, "Olá").status_code == 200
    assert ask(api_client, "Olá").status_code == 429
    bad = api_client.post(
        "/api/assistant/chat",
        json={"messages": [{"role": "user", "content": "a"}, {"role": "assistant", "content": "b"}]},
        headers=CHEFE,
    )
    assert bad.status_code == 422


def test_rejected_key_is_reported_without_details(api_client, enabled):
    request = httpx2.Request("POST", "https://api.anthropic.com/v1/messages")
    error = anthropic.AuthenticationError("invalid x-api-key", response=httpx2.Response(401, request=request), body=None)
    enabled([error])
    res = ask(api_client, "Olá")
    assert res.status_code == 503
    assert res.json()["detail"] == "A chave da API da Anthropic foi recusada. Fale com o administrador."
