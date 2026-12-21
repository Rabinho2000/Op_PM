"""Saldo anual de férias (23 dias úteis, 1 de aniversário, transitam) e aniversários."""
from __future__ import annotations

import datetime as dt

from app.models.absence import Absence
from app.models.holiday import Holiday
from app.models.identity import User
from app.models.people import Person
from app.security.permissions import can_approve_absence, load_auth_context
from app.services.vacation_balances import compute_balances, working_days

CHEFE = "chefe.sintetico@example.invalid"
PM_UM = "pm.um.sintetico@example.invalid"
COMERCIAL = "comercial.sintetico@example.invalid"
FINANCEIRO = "financeiro.sintetico@example.invalid"


def _h(email: str) -> dict[str, str]:
    return {"X-Dev-User-Email": email}


def _pm(db) -> Person:
    return db.query(Person).filter(Person.email == PM_UM).one()


def _create(api_client, person, start: dt.date, end: dt.date, type_: str = "ferias", email: str = PM_UM):
    return api_client.post(
        "/api/absences",
        json={"person_id": str(person.id), "start_date": str(start), "end_date": str(end), "type": type_},
        headers=_h(email),
    )


def _balance(api_client, person, year: int, email: str = CHEFE) -> dict:
    response = api_client.get(f"/api/vacations/balances?year={year}", headers=_h(email))
    assert response.status_code == 200, response.text
    return next(item for item in response.json() if item["person_id"] == str(person.id))


def test_working_days_skip_weekends_and_holidays():
    # Segunda 2 a domingo 8 de março de 2026, com um feriado na quarta.
    assert working_days(dt.date(2026, 3, 2), dt.date(2026, 3, 8), {dt.date(2026, 3, 4)}) == 4


def test_two_calendar_weeks_count_ten_working_days_and_exclude_a_holiday():
    start = dt.date(2031, 6, 9)  # segunda-feira
    end = dt.date(2031, 6, 22)  # domingo, duas semanas completas
    assert working_days(start, end, set()) == 10
    assert working_days(start, end, {dt.date(2031, 6, 10)}) == 9


def test_approval_deducts_working_days_and_pending_shows_apart(db_session, api_client):
    pm = _pm(db_session)
    db_session.add(Holiday(date=dt.date(2031, 6, 10), name="Feriado sintético", scope="nacional", is_active=True))
    db_session.flush()
    start = _balance(api_client, pm, 2031)
    assert (start["entitled_days"], start["remaining_days"], start["carried_over_days"]) == (23, 23, 0)

    # 9 a 13 de junho de 2031 (seg-sex) com feriado na terça: 4 dias úteis.
    created = _create(api_client, pm, dt.date(2031, 6, 9), dt.date(2031, 6, 13))
    assert created.status_code == 201, created.text
    assert created.json()["status"] == "pendente"
    pending = _balance(api_client, pm, 2031)
    assert (pending["pending_days"], pending["remaining_days"]) == (4, 23)

    listed = api_client.get("/api/absences?status=pendente", headers=_h(CHEFE)).json()
    row = next(item for item in listed if item["id"] == created.json()["id"])
    assert (row["balance_remaining_days"], row["balance_after_approval_days"]) == (23, 19)

    approved = api_client.post(f"/api/absences/{created.json()['id']}/approve", headers=_h(CHEFE))
    assert approved.status_code == 200, approved.text
    after = _balance(api_client, pm, 2031)
    assert (after["used_days"], after["pending_days"], after["remaining_days"]) == (4, 0, 19)


def test_vacation_list_and_balance_exclude_weekends_and_active_holiday(db_session, api_client):
    pm = _pm(db_session)
    db_session.add(Holiday(date=dt.date(2031, 6, 10), name="Feriado sintético", scope="nacional", is_active=True))
    db_session.flush()
    created = _create(api_client, pm, dt.date(2031, 6, 9), dt.date(2031, 6, 22))
    assert created.status_code == 201, created.text
    assert created.json()["working_days"] == 9

    row = next(
        absence
        for absence in api_client.get("/api/absences", headers=_h(CHEFE)).json()
        if absence["id"] == created.json()["id"]
    )
    assert row["working_days"] == 9
    assert _balance(api_client, pm, 2031)["pending_days"] == 9


def test_unused_days_carry_over_but_birthday_day_does_not(db_session, api_client):
    pm = _pm(db_session)
    db_session.add(
        Absence(
            person_id=pm.id,
            start_date=dt.date(2032, 2, 2),
            end_date=dt.date(2032, 2, 6),  # 5 dias úteis
            type="ferias",
            status="aprovada",
        )
    )
    db_session.flush()
    balances = compute_balances(db_session, [pm.id], 2033)
    # 2032: 22 de férias - 5 = 17 por gozar (o dia de aniversário não transita).
    assert balances[pm.id].carried_over_days == 17
    assert balances[pm.id].remaining_days == 23 + 17


def test_chefe_can_fix_entitlement_and_carry_over(db_session, api_client):
    pm = _pm(db_session)
    body = {"entitled_days": 25, "carried_over_days": 3, "note": "Acordo sintético"}
    assert api_client.put(f"/api/vacations/balances/{pm.id}/2034", json=body, headers=_h(PM_UM)).status_code == 403
    updated = api_client.put(f"/api/vacations/balances/{pm.id}/2034", json=body, headers=_h(CHEFE))
    assert updated.status_code == 200, updated.text
    assert (updated.json()["remaining_days"], updated.json()["carried_over_is_manual"]) == (28, True)
    assert updated.json()["note"] == "Acordo sintético"


def test_pm_sees_only_own_balance_and_commercial_too(db_session, api_client):
    pm = _pm(db_session)
    own = api_client.get("/api/vacations/balances?year=2031", headers=_h(PM_UM)).json()
    assert [item["person_id"] for item in own] == [str(pm.id)]
    everyone = api_client.get("/api/vacations/balances?year=2031", headers=_h(CHEFE)).json()
    assert len(everyone) > 1


def test_financeiro_views_all_balances_and_absences_without_write_capabilities(db_session, api_client):
    pm = _pm(db_session)
    finance_user = db_session.query(User).filter(User.email == FINANCEIRO).one()
    finance_ctx = load_auth_context(db_session, finance_user)
    assert can_approve_absence(finance_ctx) is False

    created = _create(api_client, pm, dt.date(2031, 6, 9), dt.date(2031, 6, 9))
    assert created.status_code == 201, created.text

    balances = api_client.get("/api/vacations/balances?year=2031", headers=_h(FINANCEIRO))
    assert balances.status_code == 200, balances.text
    finance_person = db_session.query(Person).filter(Person.id == finance_user.person_id).one()
    balance_person_ids = {row["person_id"] for row in balances.json()}
    assert len(balance_person_ids) > 1
    assert {str(pm.id), str(finance_person.id)} <= balance_person_ids

    absences = api_client.get("/api/absences", headers=_h(FINANCEIRO))
    assert absences.status_code == 200, absences.text
    row = next(item for item in absences.json() if item["id"] == created.json()["id"])
    assert row["person_id"] == str(pm.id)
    assert row["can_approve"] is False
    assert row["can_cancel"] is False

    assert api_client.post(f"/api/absences/{created.json()['id']}/approve", headers=_h(FINANCEIRO)).status_code == 403
    assert api_client.post(f"/api/absences/{created.json()['id']}/cancel", headers=_h(FINANCEIRO)).status_code == 403
    update = api_client.put(
        f"/api/vacations/balances/{pm.id}/2031",
        json={"entitled_days": 25, "carried_over_days": 0, "note": "Teste sintético"},
        headers=_h(FINANCEIRO),
    )
    assert update.status_code == 403


def test_birthday_day_rules(db_session, api_client):
    pm = _pm(db_session)
    pm.birth_date = dt.date(1990, 5, 14)  # em 2031, 14/05 é quarta-feira
    db_session.flush()

    outside = _create(api_client, pm, dt.date(2031, 5, 20), dt.date(2031, 5, 20), "aniversario")
    assert outside.status_code == 400
    assert "mesma semana" in outside.json()["detail"]
    two_days = _create(api_client, pm, dt.date(2031, 5, 14), dt.date(2031, 5, 15), "aniversario")
    assert two_days.status_code == 400

    same_week = _create(api_client, pm, dt.date(2031, 5, 16), dt.date(2031, 5, 16), "aniversario")
    assert same_week.status_code == 201, same_week.text
    assert same_week.json()["status"] == "pendente"
    again = _create(api_client, pm, dt.date(2031, 5, 14), dt.date(2031, 5, 14), "aniversario")
    assert again.status_code == 400

    api_client.post(f"/api/absences/{same_week.json()['id']}/approve", headers=_h(CHEFE))
    balance = _balance(api_client, pm, 2031)
    assert balance["birthday_day_used"] is True
    assert balance["remaining_days"] == 22


def test_birthday_requires_birth_date(db_session, api_client):
    pm = _pm(db_session)
    pm.birth_date = None
    db_session.flush()
    response = _create(api_client, pm, dt.date(2031, 5, 14), dt.date(2031, 5, 14), "aniversario")
    assert response.status_code == 400
    assert "data de aniversário" in response.json()["detail"]


def test_birthdays_listing_and_manual_entry_by_chefe(db_session, api_client):
    pm = _pm(db_session)
    denied = api_client.put(
        f"/api/vacations/people/{pm.id}/birth-date", json={"birth_date": "1988-11-30"}, headers=_h(PM_UM)
    )
    assert denied.status_code == 403
    saved = api_client.put(
        f"/api/vacations/people/{pm.id}/birth-date", json={"birth_date": "1988-11-30"}, headers=_h(CHEFE)
    )
    assert saved.status_code == 200, saved.text
    assert (saved.json()["month"], saved.json()["day"]) == (11, 30)

    listed = api_client.get("/api/vacations/birthdays", headers=_h(COMERCIAL))
    assert listed.status_code == 200
    row = next(item for item in listed.json() if item["person_id"] == str(pm.id))
    assert set(row) == {"person_id", "display_name", "month", "day"}  # nunca o ano
