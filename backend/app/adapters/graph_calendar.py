"""Adaptador Microsoft Graph para o calendário do planeamento.

Os eventos são criados na caixa de correio do planeamento
(`GRAPH_PLANNING_MAILBOX`) com os responsáveis como convidados: cada pessoa
recebe o convite e o evento aparece no seu calendário Outlook. Alterações e
cancelamentos propagam-se aos convidados pelo próprio Exchange.

Permissão necessária (aplicação, com consentimento de administrador):
`Calendars.ReadWrite`, idealmente restrita à caixa do planeamento por uma
Application Access Policy. Os testes injetam `transport` e nunca tocam na rede.
"""
from __future__ import annotations

import json
from typing import Any
from urllib import parse, request

from app.adapters.graph_mail import GraphApplicationClient

_GRAPH = "https://graph.microsoft.com/v1.0"


class GraphCalendarClient(GraphApplicationClient):
    def _json(self, method: str, url: str, payload: dict[str, Any] | None, what: str) -> dict[str, Any]:
        headers = {"Authorization": f"Bearer {self._token()}"}
        data = None
        if payload is not None:
            headers["Content-Type"] = "application/json"
            data = json.dumps(payload).encode()
        req = request.Request(url, data=data, headers=headers, method=method)
        body = self._post(req, what)
        return json.loads(body) if body else {}

    @staticmethod
    def _events_url(mailbox: str) -> str:
        return f"{_GRAPH}/users/{parse.quote(mailbox, safe='@')}/events"

    def create_event(self, mailbox: str, payload: dict[str, Any]) -> str:
        created = self._json("POST", self._events_url(mailbox), payload, "Criação do evento recusada")
        event_id = created.get("id")
        if not event_id:
            raise ValueError("O Graph não devolveu o identificador do evento.")
        return str(event_id)

    def update_event(self, mailbox: str, event_id: str, payload: dict[str, Any]) -> None:
        url = f"{self._events_url(mailbox)}/{parse.quote(event_id, safe='')}"
        self._json("PATCH", url, payload, "Atualização do evento recusada")

    def cancel_event(self, mailbox: str, event_id: str, comment: str) -> None:
        url = f"{self._events_url(mailbox)}/{parse.quote(event_id, safe='')}/cancel"
        self._json("POST", url, {"comment": comment}, "Cancelamento do evento recusado")
