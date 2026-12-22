"""Custos esperados (categorias do Financial) e preço de venda de uma obra."""
from __future__ import annotations

from decimal import Decimal

import pytest

from app.models.people import Person
from app.models.identity import Role, User, UserRole
from app.models.project import Project, ProjectHistory
from app.models.project_costs import COST_CATEGORIES, ProjectCostEstimate

DEMO_PROJECT = "Instalação Sintética de Demonstração"
ADMIN = "admin.sintetico@example.invalid"
CHEFE = "chefe.sintetico@example.invalid"
FIN = "financeiro.sintetico@example.invalid"
PM = "pm.um.sintetico@example.invalid"
COM = "comercial.sintetico@example.invalid"


def _h(email: str) -> dict[str, str]:
    return {"X-Dev-User-Email": email}


def _url(db_session) -> str:
    project = db_session.query(Project).filter(Project.name == DEMO_PROJECT).one()
    return f"/api/projects/{project.id}/costs"


def _user(db_session, suffix: str, role_code: str | None) -> str:
    email = f"{suffix}.costs.sintetico@example.invalid"
    person = Person(display_name=f"Pessoa sintética {suffix}", email=email, is_active=True)
    db_session.add(person)
    db_session.flush()
    user = User(person_id=person.id, email=email, is_active=True)
    db_session.add(user)
    db_session.flush()
    if role_code:
        role = db_session.query(Role).filter(Role.code == role_code).one()
        db_session.add(UserRole(user_id=user.id, role_id=role.id))
        db_session.flush()
    return email


@pytest.mark.parametrize(
    ("account", "get_status", "put_status"),
    [
        (ADMIN, 200, 200),
        (CHEFE, 200, 200),
        (FIN, 200, 200),
        (PM, 200, 403),
        (COM, 403, 403),
        ("pm-other", 404, 404),
        ("sem-papel", 403, 403),
    ],
)
def test_role_matrix(api_client, db_session, account, get_status, put_status):
    if account == "pm-other":
        account = _user(db_session, "pm-other", "project_manager")
    elif account == "sem-papel":
        account = _user(db_session, "sem-papel", None)
    url = _url(db_session)
    assert api_client.get(url, headers=_h(account)).status_code == get_status
    assert api_client.put(url, json={"sale_price": "100.00"}, headers=_h(account)).status_code == put_status


def test_empty_project_lists_all_categories(api_client, db_session):
    body = api_client.get(_url(db_session), headers=_h(PM)).json()
    assert [c["code"] for c in body["categories"]] == list(COST_CATEGORIES)
    assert body["categories"][0]["label"] == "Painéis solares"
    assert all(c["amount"] is None for c in body["categories"])
    assert body["expected_cost_total"] is None and body["sale_price"] is None
    assert body["expected_margin"] is None and body["can_edit"] is False


def test_totals_margin_partial_updates_and_history(api_client, db_session):
    url = _url(db_session)
    res = api_client.put(
        url,
        json={"categories": {"1_solar_panels": "10000.10", "4_labor": "2500.20", "20_Transport": "0.10"}, "sale_price": "20000"},
        headers=_h(CHEFE),
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert Decimal(body["expected_cost_total"]) == Decimal("12500.40")
    assert Decimal(body["sale_price"]) == Decimal("20000")
    assert Decimal(body["expected_margin"]) == Decimal("7499.60")
    assert Decimal(body["expected_margin_pct"]) == Decimal("37.5")
    assert body["updated_by"] == "Chefe Sintético"
    by_code = {c["code"]: c["amount"] for c in body["categories"]}
    assert Decimal(by_code["4_labor"]) == Decimal("2500.20") and by_code["2_inverters"] is None

    # Só as chaves enviadas mudam; null apaga; o preço fica se não for enviado.
    body = api_client.put(url, json={"categories": {"20_Transport": None, "4_labor": "3000"}}, headers=_h(FIN)).json()
    assert Decimal(body["expected_cost_total"]) == Decimal("13000.10")
    assert Decimal(body["sale_price"]) == Decimal("20000")
    assert db_session.query(ProjectCostEstimate).filter_by(category="20_Transport").count() == 0

    fields = {h.field_name for h in db_session.query(ProjectHistory).filter(ProjectHistory.field_name.like("cost.%"))}
    assert {"cost.1_solar_panels", "cost.4_labor", "cost.20_Transport", "cost.sale_price"} <= fields

    # O histórico da obra esconde os custos a quem não tem cost.view.
    project_id = url.split("/")[3]
    other = _user(db_session, "suporte", "suporte_operacoes")
    history = api_client.get(f"/api/projects/{project_id}/history", headers=_h(other))
    if history.status_code == 200:
        assert not [h for h in history.json() if h["field_name"].startswith("cost.")]
    admin_history = api_client.get(f"/api/projects/{project_id}/history", headers=_h(ADMIN)).json()
    assert any(h["field_name"] == "cost.sale_price" for h in admin_history)

    body = api_client.put(url, json={"sale_price": None}, headers=_h(ADMIN)).json()
    assert body["sale_price"] is None and body["expected_margin"] is None


@pytest.mark.parametrize(
    "payload",
    [
        {"categories": {"17_inexistente": "1"}},
        {"categories": {"1_solar_panels": "-1"}},
        {"categories": {"1_solar_panels": "1.001"}},
        {"sale_price": "abc"},
        {"outro": 1},
    ],
)
def test_invalid_payloads(api_client, db_session, payload):
    assert api_client.put(_url(db_session), json=payload, headers=_h(ADMIN)).status_code == 422
