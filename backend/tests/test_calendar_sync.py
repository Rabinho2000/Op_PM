"""Planeamento → Outlook (Microsoft Graph), com um Outlook simulado.

Nenhum teste toca na rede: o cliente Graph é substituído por `FakeOutlook`.
"""
from __future__ import annotations

import datetime as dt
import json

import pytest

from app.config import get_settings
from app.main import app
from app.models.calendar import CalendarEvent
from app.models.people import Person
from app.models.project import Project
from app.services import calendar_sync

CHEFE = {"X-Dev-User-Email": "chefe.sintetico@example.invalid"}
MAILBOX = "planeamento@example.invalid"


class FakeOutlook:
    def __init__(self):
        self.calls: list[tuple[str, str | None, dict | str | None]] = []
        self.fail: Exception | None = None
        self._next = 0

    def create_event(self, mailbox, payload):
        assert mailbox == MAILBOX
        if self.fail:
            raise self.fail
        self._next += 1
        event_id = f"graph-{self._next}"
        self.calls.append(("create", event_id, payload))
        return event_id

    def update_event(self, mailbox, event_id, payload):
        if self.fail:
            raise self.fail
        self.calls.append(("update", event_id, payload))

    def cancel_event(self, mailbox, event_id, comment):
        if self.fail:
            raise self.fail
        self.calls.append(("cancel", event_id, comment))


@pytest.fixture
def outlook(db_session, monkeypatch):
    fake = FakeOutlook()
    settings = get_settings().model_copy(
        update={"graph_enabled": True, "graph_calendar_sync_enabled": True, "graph_planning_mailbox": MAILBOX}
    )
    monkeypatch.setattr(calendar_sync, "client_factory", lambda _settings: fake)
    # Em produção a tarefa abre a sua sessão; aqui usa a sessão do teste.
    monkeypatch.setattr(
        calendar_sync, "run_calendar_sync", lambda ids: calendar_sync.sync_events(db_session, ids, settings)
    )
    app.dependency_overrides[get_settings] = lambda: settings
    yield fake
    app.dependency_overrides.pop(get_settings, None)


def _people(db) -> list[Person]:
    return (
        db.query(Person)
        .filter(Person.email.in_(["pm.um.sintetico@example.invalid", "chefe.sintetico@example.invalid"]))
        .order_by(Person.email)
        .all()
    )


def _create(api_client, db, **extra):
    project = db.query(Project).filter(Project.name == "Instalação Sintética de Demonstração").one()
    start = dt.datetime(2031, 3, 12, 9, 30, tzinfo=dt.timezone.utc)  # 09:30 em Lisboa (inverno)
    body = {
        "title": "Visita técnica sintética",
        "starts_at": start.isoformat(),
        "ends_at": (start + dt.timedelta(hours=1)).isoformat(),
        "category": "technical_visit",
        "project_id": str(project.id),
        "assigned_to_person_ids": [str(person.id) for person in _people(db)],
    }
    body.update(extra)
    response = api_client.post("/api/planning/events", json=body, headers=CHEFE)
    assert response.status_code == 201, response.text
    return response.json()


def test_creating_event_invites_responsibles_in_outlook(db_session, api_client, outlook):
    created = _create(api_client, db_session)

    assert [call[0] for call in outlook.calls] == ["create"]
    payload = outlook.calls[0][2]
    assert payload["subject"] == "Visita técnica sintética"
    assert payload["start"] == {"dateTime": "2031-03-12T09:30:00", "timeZone": "Europe/Lisbon"}
    assert payload["end"]["dateTime"] == "2031-03-12T10:30:00"
    assert sorted(a["emailAddress"]["address"] for a in payload["attendees"]) == [
        "chefe.sintetico@example.invalid",
        "pm.um.sintetico@example.invalid",
    ]
    assert payload["transactionId"] == created["id"]
    assert "Visita técnica" in payload["body"]["content"]

    event = db_session.get(CalendarEvent, created["id"])
    db_session.refresh(event)
    assert (event.graph_event_id, event.graph_sync_status) == ("graph-1", "synced")


def test_moving_and_cancelling_updates_the_same_outlook_event(db_session, api_client, outlook):
    created = _create(api_client, db_session)
    moved_start = dt.datetime(2031, 3, 13, 9, 30, tzinfo=dt.timezone.utc)
    response = api_client.patch(
        f"/api/planning/events/{created['id']}",
        json={"starts_at": moved_start.isoformat(), "ends_at": (moved_start + dt.timedelta(hours=1)).isoformat()},
        headers=CHEFE,
    )
    assert response.status_code == 200, response.text
    assert outlook.calls[-1][0:2] == ("update", "graph-1")
    assert outlook.calls[-1][2]["start"]["dateTime"] == "2031-03-13T09:30:00"
    assert "transactionId" not in outlook.calls[-1][2]

    cancelled = api_client.post(f"/api/planning/events/{created['id']}/cancel", headers=CHEFE)
    assert cancelled.status_code == 200, cancelled.text
    assert outlook.calls[-1][0:2] == ("cancel", "graph-1")
    event = db_session.get(CalendarEvent, created["id"])
    db_session.refresh(event)
    assert event.graph_sync_status == "cancelled"


def test_outlook_failure_keeps_the_event_and_can_be_retried(db_session, api_client, outlook):
    outlook.fail = RuntimeError("Graph indisponível")
    created = _create(api_client, db_session)
    event = db_session.get(CalendarEvent, created["id"])
    db_session.refresh(event)
    assert (event.graph_sync_status, event.graph_sync_error) == ("error", "Graph indisponível")

    outlook.fail = None
    retried = api_client.post(f"/api/planning/events/{created['id']}/sync", headers=CHEFE)
    assert retried.status_code == 200, retried.text
    assert retried.json()["graph_sync_status"] == "synced"
    assert calendar_sync.pending_event_ids(db_session) == []


def test_weekly_series_creates_one_outlook_event_per_occurrence(db_session, api_client, outlook):
    _create(api_client, db_session, recurrence="weekly", recurrence_until="2031-03-26", idempotency_key="serie-sintetica-1")
    assert [call[0] for call in outlook.calls] == ["create", "create", "create"]


def test_sync_is_off_by_default_and_retry_is_refused(db_session, api_client):
    response = api_client.post(
        "/api/planning/events",
        json={
            "title": "Reunião sintética",
            "starts_at": "2031-03-12T09:30:00+00:00",
            "ends_at": "2031-03-12T10:30:00+00:00",
            "category": "meeting",
        },
        headers=CHEFE,
    )
    assert response.status_code == 201, response.text
    assert response.json()["graph_sync_status"] is None
    retry = api_client.post(f"/api/planning/events/{response.json()['id']}/sync", headers=CHEFE)
    assert retry.status_code == 409


def test_graph_calendar_client_builds_requests_without_network(tmp_path):
    from app.adapters.graph_calendar import GraphCalendarClient

    secret = tmp_path / "secret"
    secret.write_text("segredo-sintetico")
    settings = get_settings().model_copy(
        update={
            "graph_enabled": True,
            "graph_tenant_id": "tenant-sintetico",
            "graph_client_id": "client-sintetico",
            "graph_client_secret_file": str(secret),
        }
    )
    requests_seen = []

    class Response:
        def __init__(self, body: bytes):
            self.body = body

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def read(self):
            return self.body

    def transport(req, timeout):
        requests_seen.append((req.get_method(), req.full_url))
        if "oauth2" in req.full_url:
            return Response(json.dumps({"access_token": "token-sintetico"}).encode())
        if req.get_method() == "POST" and req.full_url.endswith("/events"):
            return Response(json.dumps({"id": "AAMk-sintetico"}).encode())
        return Response(b"")

    client = GraphCalendarClient(settings, transport=transport)
    assert client.create_event(MAILBOX, {"subject": "x"}) == "AAMk-sintetico"
    client.update_event(MAILBOX, "AAMk-sintetico", {"subject": "y"})
    client.cancel_event(MAILBOX, "AAMk-sintetico", "Cancelado")
    graph_calls = [call for call in requests_seen if "graph.microsoft.com" in call[1]]
    assert graph_calls == [
        ("POST", "https://graph.microsoft.com/v1.0/users/planeamento@example.invalid/events"),
        ("PATCH", "https://graph.microsoft.com/v1.0/users/planeamento@example.invalid/events/AAMk-sintetico"),
        ("POST", "https://graph.microsoft.com/v1.0/users/planeamento@example.invalid/events/AAMk-sintetico/cancel"),
    ]
