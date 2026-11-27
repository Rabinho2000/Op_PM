"""Sincronização das marcações do planeamento com o Outlook (Microsoft Graph).

Cada marcação manual é criada na caixa de correio do planeamento com os
responsáveis como convidados, por isso aparece no calendário Outlook de cada
um. Editar, mudar de dia ou cancelar na app atualiza/cancela o evento no
Outlook. Eventos do Processo (gerados) não são enviados.

A sincronização só corre com `Settings.calendar_sync_active()`; corre depois
de a alteração estar gravada (tarefa em segundo plano) e uma falha nunca
desfaz a marcação — fica `graph_sync_status="error"` com a mensagem, e pode
ser repetida (rota POST /api/planning/events/{id}/sync ou
`python -m app.cli.calendar_sync`).
"""
from __future__ import annotations

import datetime as dt
import html
import uuid
from collections.abc import Callable, Iterable
from typing import Any, Protocol
from zoneinfo import ZoneInfo

from sqlalchemy.orm import Session

from app.config import Settings
from app.models.calendar import CalendarEvent

LISBON = ZoneInfo("Europe/Lisbon")
STATUS_PENDING = "pending"
STATUS_SYNCED = "synced"
STATUS_ERROR = "error"
STATUS_CANCELLED = "cancelled"
_MAX_ERROR = 500


class CalendarClient(Protocol):
    def create_event(self, mailbox: str, payload: dict[str, Any]) -> str: ...
    def update_event(self, mailbox: str, event_id: str, payload: dict[str, Any]) -> None: ...
    def cancel_event(self, mailbox: str, event_id: str, comment: str) -> None: ...


def default_client_factory(settings: Settings) -> CalendarClient:
    from app.adapters.graph_calendar import GraphCalendarClient

    return GraphCalendarClient(settings)


# Substituível nos testes (Outlook simulado).
client_factory: Callable[[Settings], CalendarClient] = default_client_factory


def _local(value: dt.datetime) -> str:
    aware = value if value.tzinfo else value.replace(tzinfo=dt.timezone.utc)
    return aware.astimezone(LISBON).strftime("%Y-%m-%dT%H:%M:%S")


def attendee_emails(event: CalendarEvent) -> list[tuple[str, str]]:
    people = list(event.assignees or [])
    if event.assigned_to is not None and all(person.id != event.assigned_to.id for person in people):
        people.append(event.assigned_to)
    seen: set[str] = set()
    result: list[tuple[str, str]] = []
    for person in people:
        email = (person.email or "").strip()
        if email and email.lower() not in seen:
            seen.add(email.lower())
            result.append((email, person.display_name))
    return result


def build_graph_payload(event: CalendarEvent, *, category_label: str) -> dict[str, Any]:
    lines = [f"<p><strong>Tipo:</strong> {html.escape(category_label)}</p>"]
    if event.project is not None:
        lines.append(f"<p><strong>Projeto:</strong> {html.escape(event.project.name)}</p>")
    lines.append("<p>Marcação do planeamento da app de Operações. Alterações feitas na app atualizam este evento.</p>")
    payload: dict[str, Any] = {
        "subject": event.title,
        "body": {"contentType": "HTML", "content": "".join(lines)},
        "start": {"dateTime": _local(event.starts_at), "timeZone": "Europe/Lisbon"},
        "end": {"dateTime": _local(event.ends_at), "timeZone": "Europe/Lisbon"},
        "attendees": [
            {"emailAddress": {"address": email, "name": name}, "type": "required"}
            for email, name in attendee_emails(event)
        ],
        "showAs": "busy",
        "allowNewTimeProposals": False,
    }
    if event.project is not None and event.project.address:
        payload["location"] = {"displayName": event.project.address}
    return payload


def _category_label(code: str) -> str:
    from app.services.planning import CALENDAR_EVENT_CATEGORIES

    return CALENDAR_EVENT_CATEGORIES.get(code, ("Outro", ""))[0]


def mark_pending(events: Iterable[CalendarEvent], settings: Settings) -> list[uuid.UUID]:
    """Marca as marcações como «por sincronizar» e devolve os IDs a enviar."""
    if not settings.calendar_sync_active():
        return []
    ids: list[uuid.UUID] = []
    for event in events:
        event.graph_sync_status = STATUS_PENDING
        event.graph_sync_error = None
        ids.append(event.id)
    return ids


def sync_event(event: CalendarEvent, client: CalendarClient, mailbox: str) -> None:
    """Envia o estado atual da marcação para o Outlook; não faz commit."""
    try:
        if event.status == "cancelado":
            if event.graph_event_id:
                client.cancel_event(mailbox, event.graph_event_id, "Marcação cancelada no planeamento.")
            event.graph_sync_status = STATUS_CANCELLED
        else:
            payload = build_graph_payload(event, category_label=_category_label(event.category))
            if event.graph_event_id:
                try:
                    client.update_event(mailbox, event.graph_event_id, payload)
                except Exception as exc:  # o evento foi apagado no Outlook: cria de novo
                    if getattr(exc, "status", None) != 404:
                        raise
                    event.graph_event_id = client.create_event(mailbox, {**payload, "transactionId": str(event.id)})
            else:
                # transactionId evita duplicados se o pedido for repetido.
                event.graph_event_id = client.create_event(mailbox, {**payload, "transactionId": str(event.id)})
            event.graph_sync_status = STATUS_SYNCED
        event.graph_sync_error = None
        event.graph_synced_at = dt.datetime.now(dt.timezone.utc)
    except Exception as exc:  # noqa: BLE001 — a falha fica registada na marcação
        event.graph_sync_status = STATUS_ERROR
        event.graph_sync_error = (str(exc) or exc.__class__.__name__)[:_MAX_ERROR]


def sync_events(db: Session, event_ids: Iterable[uuid.UUID], settings: Settings) -> int:
    """Sincroniza as marcações indicadas; devolve quantas ficaram sincronizadas."""
    ids = list(event_ids)
    if not ids or not settings.calendar_sync_active():
        return 0
    events = db.query(CalendarEvent).filter(CalendarEvent.id.in_(ids)).all()
    try:
        client = client_factory(settings)
    except Exception as exc:  # noqa: BLE001 — configuração incompleta
        for event in events:
            event.graph_sync_status = STATUS_ERROR
            event.graph_sync_error = (str(exc) or "Microsoft Graph indisponível.")[:_MAX_ERROR]
        db.commit()
        return 0
    mailbox = settings.graph_planning_mailbox.strip()
    for event in events:
        sync_event(event, client, mailbox)
        db.commit()
    return sum(1 for event in events if event.graph_sync_status in (STATUS_SYNCED, STATUS_CANCELLED))


def run_calendar_sync(event_ids: list[uuid.UUID]) -> None:
    """Tarefa em segundo plano: abre a sua própria sessão de base de dados."""
    from app.config import get_settings
    from app.db import SessionLocal

    db = SessionLocal()
    try:
        sync_events(db, event_ids, get_settings())
    finally:
        db.close()


def pending_event_ids(db: Session) -> list[uuid.UUID]:
    rows = (
        db.query(CalendarEvent.id)
        .filter(CalendarEvent.graph_sync_status.in_((STATUS_PENDING, STATUS_ERROR)))
        .all()
    )
    return [row[0] for row in rows]
