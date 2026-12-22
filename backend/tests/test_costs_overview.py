"""Página Custos: visão de todas as obras visíveis, por obra, categoria, mês e ano."""
from __future__ import annotations

from decimal import Decimal

from app.models.identity import Role, User, UserRole
from app.models.people import Person
from app.models.project import Project

DEMO_PROJECT = "Instalação Sintética de Demonstração"
CHEFE = {"X-Dev-User-Email": "chefe.sintetico@example.invalid"}
PM = {"X-Dev-User-Email": "pm.um.sintetico@example.invalid"}
COM = {"X-Dev-User-Email": "comercial.sintetico@example.invalid"}
URL = "/api/costs/overview"


def _cost(category: str, amount: str, day: str | None) -> dict:
    return {"category": category, "amount": amount, "document_date": day, "supplier": "Fornecedor Sintético", "document_number": "", "description": ""}


def _seed(api_client, db_session) -> Project:
    demo = db_session.query(Project).filter(Project.name == DEMO_PROJECT).one()
    url = f"/api/projects/{demo.id}/costs"
    assert api_client.put(
        url, json={"categories": {"1_solar_panels": "10000", "4_labor": "2000"}, "sale_price": "20000"}, headers=CHEFE
    ).status_code == 200
    for body in (
        _cost("1_solar_panels", "6000", "2026-10-05"),
        _cost("1_solar_panels", "3000", "2026-11-20"),
        _cost("4_labor", "-500", "2026-11-25"),  # nota de crédito
        _cost("4_labor", "1500", "2025-12-31"),
    ):
        assert api_client.post(f"{url}/actual", json=body, headers=CHEFE).status_code == 201
    return demo


def _row(body: dict, project_id) -> dict:
    return next(p for p in body["projects"] if p["id"] == str(project_id))


def test_overview_totals_categories_months_and_years(api_client, db_session):
    demo = _seed(api_client, db_session)
    body = api_client.get(URL, headers=CHEFE).json()

    row = _row(body, demo.id)
    assert Decimal(row["expected_cost"]) == 12000 and Decimal(row["sale_price"]) == 20000
    assert Decimal(row["expected_margin"]) == 8000 and Decimal(row["expected_margin_pct"]) == Decimal("40.0")
    assert Decimal(row["actual_cost_all_time"]) == 10000 and Decimal(row["spent_pct"]) == Decimal("83.3")
    assert Decimal(row["current_margin"]) == 10000 and row["last_cost_date"] == "2026-11-25"
    # Obras com valores aparecem primeiro.
    assert body["projects"][0]["id"] == str(demo.id)

    assert {y["year"]: Decimal(y["actual"]) for y in body["years"]} == {2025: 1500, 2026: 8500}
    assert {m["month"]: Decimal(m["actual"]) for m in body["months"]} == {"2025-12": 1500, "2026-10": 6000, "2026-11": 2500}
    cats = {c["code"]: (Decimal(c["expected"]), Decimal(c["actual"])) for c in body["categories"]}
    assert cats["1_solar_panels"] == (10000, 9000) and cats["4_labor"] == (2000, 1000)
    assert Decimal(body["totals"]["actual_cost"]) == 10000 and body["totals"]["actual_documents"] == 4

    # Período: só novembro de 2026 conta para o real; esperado e venda não mudam.
    body = api_client.get(URL, params={"date_from": "2026-11-01", "date_to": "2026-11-30"}, headers=CHEFE).json()
    row = _row(body, demo.id)
    assert Decimal(row["actual_cost"]) == 2500 and Decimal(row["actual_cost_all_time"]) == 10000
    assert Decimal(row["expected_cost"]) == 12000
    assert [m["month"] for m in body["months"]] == ["2026-11"]
    assert len(body["years"]) == 2  # anos: sempre o histórico todo
    assert Decimal(body["totals"]["actual_cost"]) == 2500 and body["totals"]["actual_documents"] == 2


def test_overview_permissions_and_scope(api_client, db_session):
    demo = _seed(api_client, db_session)
    assert api_client.get(URL, headers=COM).status_code == 403
    assert api_client.get(URL, params={"date_from": "2026-12-01", "date_to": "2026-01-01"}, headers=CHEFE).status_code == 422

    # O PM dono vê a sua obra; outro PM não a vê.
    assert any(p["id"] == str(demo.id) for p in api_client.get(URL, headers=PM).json()["projects"])
    person = Person(display_name="PM sintético sem obras", email="pm.sem.obras@example.invalid", is_active=True)
    db_session.add(person)
    db_session.flush()
    user = User(person_id=person.id, email=person.email, is_active=True)
    db_session.add(user)
    db_session.flush()
    role = db_session.query(Role).filter(Role.code == "project_manager").one()
    db_session.add(UserRole(user_id=user.id, role_id=role.id))
    db_session.flush()
    body = api_client.get(URL, headers={"X-Dev-User-Email": person.email}).json()
    assert all(p["id"] != str(demo.id) for p in body["projects"])
    assert Decimal(body["totals"]["actual_cost"]) == 0
