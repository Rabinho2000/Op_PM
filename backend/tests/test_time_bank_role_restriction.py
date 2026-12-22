"""Banco de Horas só para Chefe de Operações, Administrador e PMs."""
from __future__ import annotations

import pytest

from app.security.catalog import ROLE_PERMISSIONS

TIME_BANK = {"time_bank.view_own", "time_bank.view_all", "time_bank.manage_all", "time_bank.log_own"}


@pytest.mark.parametrize(
    ("role", "expected"),
    [
        ("administrador", TIME_BANK),
        ("chefe_operacoes", {"time_bank.view_all", "time_bank.manage_all"}),
        ("project_manager", {"time_bank.view_own", "time_bank.log_own"}),
        ("comercial", set()),
        ("financeiro", set()),
        ("suporte_operacoes", set()),
        ("instalador_colaborador", set()),
    ],
)
def test_time_bank_grants_by_role(role, expected):
    assert TIME_BANK & set(ROLE_PERMISSIONS[role]) == expected


@pytest.mark.parametrize(
    ("email", "status"),
    [
        ("chefe.sintetico@example.invalid", 200),
        ("pm.um.sintetico@example.invalid", 200),
        ("comercial.sintetico@example.invalid", 403),
        ("financeiro.sintetico@example.invalid", 403),
    ],
)
def test_time_bank_entries_route_by_role(api_client, email, status):
    response = api_client.get("/api/time-bank/entries", headers={"X-Dev-User-Email": email})
    assert response.status_code == status, response.text
