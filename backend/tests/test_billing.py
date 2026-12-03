"""Faturação: notificações ao Financeiro e previsão pelo calendário de obras."""
from __future__ import annotations

import datetime as dt

import pytest

from app.config import get_settings
from app.models.notification import Notification
from app.models.project import Project
from app.models.project_payments import ProjectPaymentMilestone

CHEFE = {"X-Dev-User-Email": "chefe.sintetico@example.invalid"}
ADMIN = {"X-Dev-User-Email": "admin.sintetico@example.invalid"}
FIN = {"X-Dev-User-Email": "financeiro.sintetico@example.invalid"}
PM = {"X-Dev-User-Email": "pm.um.sintetico@example.invalid"}
COM = {"X-Dev-User-Email": "comercial.sintetico@example.invalid"}


def _billing_notes(db_session, project_id) -> list[str]:
    return sorted(
        n.related_entity_type.removeprefix("payment_milestone:")
        for n in db_session.query(Notification).filter(
            Notification.kind == "billing_ready", Notification.project_id == project_id
        )
    )


def _status(api_client, project_id, status):
    response = api_client.patch(f"/api/projects/{project_id}/status", json={"lifecycle_status": status, "note": ""}, headers=CHEFE)
    assert response.status_code == 200, response.text


def _create(api_client, name="Obra Sintética Faturação") -> str:
    response = api_client.post("/api/projects", json={"name": name, "lifecycle_status": "preparacao"}, headers=ADMIN)
    assert response.status_code == 201, response.text
    return response.json()["id"]


def test_notifications_follow_each_billing_step_once(api_client, db_session):
    project_id = _create(api_client)
    # Criada na app: adjudicação.
    assert _billing_notes(db_session, project_id) == ["adjudicacao"]
    # A notificação chega ao Financeiro pelo sino.
    bell = api_client.get("/api/me/notifications", headers=FIN).json()["items"]
    assert any(item["message"] == "Pode faturar: Adjudicação — Obra Sintética Faturação" for item in bell)

    _status(api_client, project_id, "construcao")
    assert _billing_notes(db_session, project_id) == ["adjudicacao", "entrada_obra"]
    _status(api_client, project_id, "construido")
    _status(api_client, project_id, "construcao")  # voltar atrás não repete
    _status(api_client, project_id, "entregue_cliente")
    assert _billing_notes(db_session, project_id) == ["adjudicacao", "entrada_obra", "fim_obra"]

    # Certificado provisório da DGEG com a obra entregue: certificado final.
    response = api_client.patch(
        f"/api/projects/{project_id}/licensing-data", json={"provisional_certificate_date": "2026-11-30"}, headers=CHEFE
    )
    assert response.status_code == 200, response.text
    assert _billing_notes(db_session, project_id) == ["adjudicacao", "certificado_final", "entrada_obra", "fim_obra"]
    # Só o Financeiro (não o Administrador nem o PM).
    recipients = {n.user_id for n in db_session.query(Notification).filter(Notification.kind == "billing_ready")}
    assert len(recipients) == 1


def test_provisional_certificate_before_delivery_waits_and_invoiced_is_skipped(api_client, db_session):
    project_id = _create(api_client, "Obra Sintética Certificado")
    api_client.patch(f"/api/projects/{project_id}/licensing-data", json={"provisional_certificate_date": "2026-11-01"}, headers=CHEFE)
    assert "certificado_final" not in _billing_notes(db_session, project_id)
    # Fim de obra já faturado: ao entregar, só o certificado final é avisado.
    assert api_client.put(f"/api/projects/{project_id}/payments/fim_obra", json={"invoiced": True}, headers=FIN).status_code == 200
    _status(api_client, project_id, "entregue_cliente")
    assert _billing_notes(db_session, project_id) == ["adjudicacao", "certificado_final", "entrada_obra"]


def test_jump_to_final_certificate_makes_everything_billable(api_client, db_session):
    project_id = _create(api_client, "Obra Sintética Salto")
    _status(api_client, project_id, "certificado_final")
    assert _billing_notes(db_session, project_id) == ["adjudicacao", "certificado_final", "entrada_obra", "fim_obra"]


def test_forecast_uses_works_calendar(api_client, db_session, monkeypatch):
    monkeypatch.setattr(get_settings(), "payment_milestone_split", "adjudicacao=30,entrada_obra=40,fim_obra=20,certificado_final=10")
    monkeypatch.setattr(get_settings(), "billing_certificate_lag_days", 45)
    project_id = _create(api_client, "Obra Sintética Previsão")
    project = db_session.get(Project, project_id)
    project.work_start_date = dt.date(2027, 1, 10)
    project.work_end_date = dt.date(2027, 2, 20)
    db_session.add(ProjectPaymentMilestone(project_id=project.id, milestone="adjudicacao", invoiced=True))
    db_session.commit()
    api_client.put(f"/api/projects/{project_id}/costs", json={"sale_price": "10000"}, headers=CHEFE)

    body = api_client.get("/api/billing/forecast", headers=FIN).json()
    items = {i["milestone"]: i for i in body["items"] if i["project_id"] == project_id}
    assert "adjudicacao" not in items  # já faturada
    assert (items["entrada_obra"]["state"], items["entrada_obra"]["date"], items["entrada_obra"]["amount"]) == ("previsto", "2027-01-10", "4000.00")
    assert (items["fim_obra"]["date"], items["fim_obra"]["date_source"]) == ("2027-02-20", "fim_obra")
    assert (items["certificado_final"]["date"], items["certificado_final"]["date_source"]) == ("2027-04-06", "estimativa")
    assert body["certificate_lag_days"] == 45

    _status(api_client, project_id, "construcao")
    items = {i["milestone"]: i for i in api_client.get("/api/billing/forecast", headers=FIN).json()["items"] if i["project_id"] == project_id}
    assert items["entrada_obra"]["state"] == "faturavel"


@pytest.mark.parametrize(("headers", "status"), [(FIN, 200), (ADMIN, 200), (PM, 200), (COM, 403)])
def test_forecast_permissions(api_client, headers, status):
    # payment.view: Administrador, Chefe, Financeiro e PM (só as suas obras).
    assert api_client.get("/api/billing/forecast", headers=headers).status_code == status


def test_project_list_shows_provisional_certificate(api_client, db_session):
    project_id = _create(api_client, "Obra Sintética Caixa")
    api_client.patch(f"/api/projects/{project_id}/licensing-data", json={"provisional_certificate_date": "2026-11-02"}, headers=CHEFE)
    rows = {p["id"]: p for p in api_client.get("/api/projects", headers=CHEFE).json()}
    assert rows[project_id]["provisional_certificate_date"] == "2026-11-02"
    assert rows[project_id]["can_edit_licensing_data"] is True


TERMS = {"adjudicacao_pct": "20", "entrada_obra_pct": "50", "fim_obra_pct": "25", "certificado_final_pct": "5"}


def test_payment_terms_per_project_override_general_split(api_client, db_session, monkeypatch):
    monkeypatch.setattr(get_settings(), "payment_milestone_split", "adjudicacao=30,entrada_obra=40,fim_obra=20,certificado_final=10")
    project_id = _create(api_client, "Obra Sintética Contrato")
    url = f"/api/projects/{project_id}/costs"
    api_client.put(url, json={"sale_price": "10000"}, headers=CHEFE)
    assert api_client.get(url, headers=CHEFE).json()["payment_terms"] is None

    # Validação: têm de somar 100 %; o PM não edita.
    assert api_client.put(f"{url}/payment-terms", json={**TERMS, "certificado_final_pct": "10"}, headers=CHEFE).status_code == 422
    assert api_client.put(f"{url}/payment-terms", json={**TERMS, "adjudicacao_pct": "-5", "entrada_obra_pct": "75"}, headers=CHEFE).status_code == 422
    assert api_client.put(f"{url}/payment-terms", json=TERMS, headers=PM).status_code in (403, 404)

    body = api_client.put(f"{url}/payment-terms", json=TERMS, headers=FIN)
    assert body.status_code == 200, body.text
    terms = body.json()["payment_terms"]
    assert terms["total_pct"] == "100.00" and terms["source"] == "manual"
    by_code = {m["code"]: m for m in terms["milestones"]}
    assert by_code["entrada_obra"]["amount"] == "5000.00"
    assert by_code["adjudicacao"]["invoiced"] is False

    # A previsão usa as % do contrato desta obra, não a geral.
    items = {i["milestone"]: i for i in api_client.get("/api/billing/forecast", headers=FIN).json()["items"] if i["project_id"] == project_id}
    assert items["adjudicacao"]["amount"] == "2000.00"
    assert items["certificado_final"]["amount"] == "500.00"


FIVE = {
    "adjudicacao_pct": "15",
    "entrada_obra_pct": "25",
    "fim_obra_pct": "40",
    "pos_entrega_pct": "15",
    "certificado_final_pct": "5",
}


def _forecast(api_client, project_id) -> dict:
    items = api_client.get("/api/billing/forecast", headers=FIN).json()["items"]
    return {i["milestone"]: i for i in items if i["project_id"] == project_id}


def test_post_delivery_milestone_only_where_the_contract_has_it(api_client, db_session):
    from app.models.project import ProjectHistory

    plain = _create(api_client, "Obra Sintética Quatro Marcos")
    five = _create(api_client, "Obra Sintética Cinco Marcos")
    url = f"/api/projects/{five}/costs"
    api_client.put(url, json={"sale_price": "10000"}, headers=CHEFE)
    saved = api_client.put(f"{url}/payment-terms", json=FIVE, headers=FIN)
    assert saved.status_code == 200, saved.text
    codes = [m["code"] for m in saved.json()["payment_terms"]["milestones"]]
    assert codes == ["adjudicacao", "entrada_obra", "fim_obra", "pos_entrega", "certificado_final"]

    rows = {p["id"]: p for p in api_client.get("/api/projects", headers=FIN).json()}
    assert "pos_entrega" not in rows[plain]["payment_milestones"]
    assert rows[five]["payment_milestones"][3] == "pos_entrega"
    assert [m["milestone"] for m in api_client.get(f"/api/projects/{plain}/payments", headers=FIN).json()] == [
        "adjudicacao", "entrada_obra", "fim_obra", "certificado_final"
    ]
    assert "pos_entrega" not in _forecast(api_client, plain)

    # Entregue hoje: Fim de Obra já; 30 dias após entrega previsto para daqui a 30 dias.
    for status in ("construcao", "entregue_cliente"):
        _status(api_client, five, status)
    items = _forecast(api_client, five)
    assert items["fim_obra"]["state"] == "faturavel"
    assert items["pos_entrega"]["state"] == "previsto"
    assert items["pos_entrega"]["date_source"] == "entrega"
    assert items["pos_entrega"]["date"] == (dt.date.today() + dt.timedelta(days=30)).isoformat()
    assert items["pos_entrega"]["amount"] == "1500.00"
    assert "pos_entrega" not in _billing_notes(db_session, five)

    # Passados 31 dias: faturável e o Financeiro é notificado (uma vez).
    db_session.query(ProjectHistory).filter(
        ProjectHistory.project_id == five, ProjectHistory.field_name == "lifecycle_status"
    ).update({"changed_at": dt.datetime.now(dt.UTC) - dt.timedelta(days=31)})
    db_session.commit()
    assert _forecast(api_client, five)["pos_entrega"]["state"] == "faturavel"
    assert _billing_notes(db_session, five).count("pos_entrega") == 1
    api_client.get("/api/billing/forecast", headers=FIN)
    assert _billing_notes(db_session, five).count("pos_entrega") == 1

    # Marcar a fatura emitida tira-o da previsão.
    marked = api_client.put(f"/api/projects/{five}/payments/pos_entrega", json={"invoiced": True}, headers=FIN)
    assert marked.status_code == 200, marked.text
    assert "pos_entrega" not in _forecast(api_client, five)


def test_post_delivery_milestone_jumping_to_certificate(api_client, db_session):
    project_id = _create(api_client, "Obra Sintética Certificado Direto")
    api_client.put(f"/api/projects/{project_id}/costs/payment-terms", json=FIVE, headers=FIN)
    _status(api_client, project_id, "certificado_final")
    assert "pos_entrega" in _billing_notes(db_session, project_id)


def test_forecast_checks_permission_before_creating_due_notifications(api_client, db_session):
    from app.models.project import ProjectHistory

    project_id = _create(api_client, "Obra Sintética Permissões Faturação")
    api_client.put(f"/api/projects/{project_id}/costs/payment-terms", json=FIVE, headers=FIN)
    _status(api_client, project_id, "construcao")
    _status(api_client, project_id, "entregue_cliente")
    db_session.query(ProjectHistory).filter(
        ProjectHistory.project_id == project_id, ProjectHistory.field_name == "lifecycle_status"
    ).update({"changed_at": dt.datetime.now(dt.UTC) - dt.timedelta(days=31)})
    db_session.commit()

    notifications_before = db_session.query(Notification).filter(
        Notification.kind == "billing_ready", Notification.project_id == project_id
    ).count()
    denied = api_client.get("/api/billing/forecast", headers=COM)
    assert denied.status_code == 403
    assert denied.json()["detail"] == "Sem permissão para ver a faturação."
    assert db_session.query(Notification).filter(
        Notification.kind == "billing_ready", Notification.project_id == project_id
    ).count() == notifications_before
    assert "pos_entrega" not in _billing_notes(db_session, project_id)

    allowed = api_client.get("/api/billing/forecast", headers=FIN)
    assert allowed.status_code == 200, allowed.text
    assert db_session.query(Notification).filter(
        Notification.kind == "billing_ready", Notification.project_id == project_id
    ).count() > notifications_before
    assert _billing_notes(db_session, project_id).count("pos_entrega") == 1
