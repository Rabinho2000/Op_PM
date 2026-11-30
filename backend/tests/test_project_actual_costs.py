"""Custos reais de uma obra (compras/faturas), ao lado do custo esperado."""
from __future__ import annotations

from decimal import Decimal

import pytest

from app.models.project import Project, ProjectHistory
from app.models.project_costs import ProjectActualCost

DEMO_PROJECT = "Instalação Sintética de Demonstração"
CHEFE = {"X-Dev-User-Email": "chefe.sintetico@example.invalid"}
FIN = {"X-Dev-User-Email": "financeiro.sintetico@example.invalid"}
PM = {"X-Dev-User-Email": "pm.um.sintetico@example.invalid"}

INVOICE = {
    "category": "1_solar_panels",
    "amount": "4200.50",
    "document_date": "2026-11-20",
    "supplier": "Fornecedor Sintético A",
    "document_number": "PF 2026/123",
    "description": "Módulos FV (proforma)",
}


def _url(db_session) -> str:
    project = db_session.query(Project).filter(Project.name == DEMO_PROJECT).one()
    return f"/api/projects/{project.id}/costs"


def test_add_edit_delete_actual_costs_with_totals_and_history(api_client, db_session):
    url = _url(db_session)
    api_client.put(url, json={"categories": {"1_solar_panels": "5000"}}, headers=CHEFE)

    res = api_client.post(f"{url}/actual", json=INVOICE, headers=FIN)
    assert res.status_code == 201, res.text
    res = api_client.post(f"{url}/actual", json={**INVOICE, "amount": "300", "document_date": "2026-11-25", "document_number": "FT 9"}, headers=CHEFE)
    body = api_client.post(
        f"{url}/actual", json={"category": "1_solar_panels", "amount": "-100", "description": "Nota de crédito"}, headers=FIN
    ).json()

    assert Decimal(body["actual_cost_total"]) == Decimal("4400.50")
    solar = body["categories"][0]
    assert Decimal(solar["amount"]) == 5000 and Decimal(solar["actual_amount"]) == Decimal("4400.50")
    assert body["categories"][1]["actual_amount"] is None
    # Mais recentes primeiro; sem data no fim.
    assert [c["document_number"] for c in body["actual_costs"]] == ["FT 9", "PF 2026/123", ""]
    first = body["actual_costs"][1]
    assert first["category_label"] == "Painéis solares" and first["created_by"] == "Financeiro Sintético"
    assert first["source"] == "manual"

    cost_id = first["id"]
    body = api_client.put(f"{url}/actual/{cost_id}", json={**INVOICE, "category": "2_inverters", "amount": "4000"}, headers=CHEFE).json()
    assert Decimal(body["categories"][1]["actual_amount"]) == 4000
    body = api_client.delete(f"{url}/actual/{cost_id}", headers=CHEFE).json()
    assert Decimal(body["actual_cost_total"]) == 200
    assert db_session.query(ProjectActualCost).count() == 2

    changes = db_session.query(ProjectHistory).filter(ProjectHistory.field_name == "cost.actual").all()
    assert len(changes) == 5
    assert any(c.new_value == "1_solar_panels 4200.50 · Fornecedor Sintético A · PF 2026/123 · 2026-11-20" for c in changes)
    assert any(c.old_value and c.old_value.startswith("2_inverters 4000.00") and c.new_value is None for c in changes)


def test_permissions_and_scope(api_client, db_session):
    url = _url(db_session)
    assert api_client.post(f"{url}/actual", json=INVOICE, headers=PM).status_code == 403
    cost_id = api_client.post(f"{url}/actual", json=INVOICE, headers=FIN).json()["actual_costs"][0]["id"]
    # O PM vê (cost.view) mas não altera.
    assert api_client.get(url, headers=PM).json()["actual_costs"][0]["id"] == cost_id
    assert api_client.delete(f"{url}/actual/{cost_id}", headers=PM).status_code == 403

    other = db_session.query(Project).filter(Project.name != DEMO_PROJECT).first()
    assert api_client.delete(f"/api/projects/{other.id}/costs/actual/{cost_id}", headers=FIN).status_code == 404
    assert api_client.delete(f"{url}/actual/00000000-0000-0000-0000-000000000000", headers=FIN).status_code == 404


@pytest.mark.parametrize(
    "changes",
    [
        {"category": "17_inexistente"},
        {"amount": "0"},
        {"amount": "1.005"},
        {"supplier": "x" * 201},
        {"document_date": "30/11/2026"},
        {"outro": "campo"},
    ],
)
def test_invalid_actual_costs(api_client, db_session, changes):
    assert api_client.post(f"{_url(db_session)}/actual", json={**INVOICE, **changes}, headers=FIN).status_code == 422
