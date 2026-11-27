"""Saldo anual de férias e regras do dia de aniversário.

Regras (pedido de Operações, 26/11/2026):
- Cada pessoa tem 23 dias por ano: 22 de férias + 1 dia de aniversário.
- Contam só dias úteis (segunda a sexta, sem feriados ativos).
- Só as ausências **aprovadas** descontam; as pendentes aparecem à parte.
- Os dias de férias por gozar transitam para o ano seguinte. O dia de
  aniversário não transita: goza-se no próprio dia ou na mesma semana.
- Só transitam dias de um ano com registos na app (férias ou ajuste); para
  anos anteriores ao uso da app, o Chefe fixa o transitado à mão.
- O Chefe pode fixar, por ano, os dias de direito e os dias transitados
  (VacationYearBalance); sem registo usa-se 23 e o transitado calculado.
"""
from __future__ import annotations

import datetime as dt
import uuid
from collections import defaultdict
from collections.abc import Iterable
from dataclasses import dataclass

from sqlalchemy.orm import Session

from app.models.absence import (
    STATUS_APROVADA,
    STATUS_PENDENTE,
    TYPE_ANIVERSARIO,
    TYPE_FERIAS,
    Absence,
)
from app.models.holiday import Holiday
from app.models.people import Person
from app.models.vacation_balance import BIRTHDAY_DAYS, DEFAULT_ANNUAL_VACATION_DAYS, VacationYearBalance


@dataclass(frozen=True)
class VacationBalance:
    person_id: uuid.UUID
    year: int
    entitled_days: int
    carried_over_days: int
    carried_over_is_manual: bool
    used_days: int
    pending_days: int
    birthday_day_used: bool
    remaining_days: int


def holiday_dates(db: Session, start: dt.date, end: dt.date) -> set[dt.date]:
    rows = (
        db.query(Holiday.date)
        .filter(Holiday.is_active.is_(True), Holiday.date >= start, Holiday.date <= end)
        .all()
    )
    return {row[0] for row in rows}


def working_days(start: dt.date, end: dt.date, holidays: set[dt.date]) -> int:
    count = 0
    day = start
    while day <= end:
        if day.weekday() < 5 and day not in holidays:
            count += 1
        day += dt.timedelta(days=1)
    return count


def _days_in_year(absence: Absence, year: int, holidays: set[dt.date]) -> int:
    start = max(absence.start_date, dt.date(year, 1, 1))
    end = min(absence.end_date, dt.date(year, 12, 31))
    return working_days(start, end, holidays) if start <= end else 0


def birthday_in_year(birth_date: dt.date, year: int) -> dt.date:
    try:
        return birth_date.replace(year=year)
    except ValueError:  # 29 de fevereiro num ano comum
        return dt.date(year, 2, 28)


def birthday_week(birth_date: dt.date, year: int) -> tuple[dt.date, dt.date]:
    birthday = birthday_in_year(birth_date, year)
    monday = birthday - dt.timedelta(days=birthday.weekday())
    return monday, monday + dt.timedelta(days=6)


def validate_birthday_absence(db: Session, *, person: Person, start: dt.date, end: dt.date) -> None:
    """Levanta ValueError se o dia de aniversário não cumprir as regras."""
    if start != end:
        raise ValueError("O dia de aniversário é um único dia.")
    if person.birth_date is None:
        raise ValueError(
            "Esta pessoa não tem data de aniversário registada. Peça ao Chefe de Operações para a introduzir."
        )
    monday, sunday = birthday_week(person.birth_date, start.year)
    if not monday <= start <= sunday:
        raise ValueError(
            "O dia de aniversário tem de ser gozado no próprio dia ou na mesma semana "
            f"({monday.strftime('%d/%m')} a {sunday.strftime('%d/%m')})."
        )
    if start.weekday() >= 5 or start in holiday_dates(db, start, start):
        raise ValueError("O dia de aniversário tem de ser um dia útil.")
    existing = (
        db.query(Absence.id)
        .filter(
            Absence.person_id == person.id,
            Absence.type == TYPE_ANIVERSARIO,
            Absence.status.in_((STATUS_PENDENTE, STATUS_APROVADA)),
            Absence.start_date >= dt.date(start.year, 1, 1),
            Absence.start_date <= dt.date(start.year, 12, 31),
        )
        .first()
    )
    if existing is not None:
        raise ValueError(f"O dia de aniversário de {start.year} já foi marcado.")


def compute_balances(db: Session, person_ids: Iterable[uuid.UUID], year: int) -> dict[uuid.UUID, VacationBalance]:
    """Saldos de várias pessoas num ano, em três queries."""
    ids = list(person_ids)
    if not ids:
        return {}
    absences = (
        db.query(Absence)
        .filter(
            Absence.person_id.in_(ids),
            Absence.type.in_((TYPE_FERIAS, TYPE_ANIVERSARIO)),
            Absence.status.in_((STATUS_PENDENTE, STATUS_APROVADA)),
            Absence.start_date <= dt.date(year, 12, 31),
        )
        .all()
    )
    rows = (
        db.query(VacationYearBalance)
        .filter(VacationYearBalance.person_id.in_(ids), VacationYearBalance.year <= year)
        .all()
    )
    first_years = [a.start_date.year for a in absences] + [r.year for r in rows]
    first_year = min(first_years, default=year)
    holidays = holiday_dates(db, dt.date(first_year, 1, 1), dt.date(year, 12, 31))

    by_person: dict[uuid.UUID, list[Absence]] = defaultdict(list)
    for absence in absences:
        by_person[absence.person_id].append(absence)
    rows_by_key = {(r.person_id, r.year): r for r in rows}

    result: dict[uuid.UUID, VacationBalance] = {}
    for pid in ids:
        person_absences = by_person.get(pid, [])
        # Só transitam dias de anos com registos (férias ou ajuste do Chefe): sem dados não se
        # presume que a pessoa ficou com os 22 dias por gozar. Recua enquanto houver registos.
        years_with_data = {
            y
            for absence in person_absences
            for y in range(absence.start_date.year, absence.end_date.year + 1)
        } | {y for (p, y) in rows_by_key if p == pid}
        start_year = year
        while start_year - 1 in years_with_data:
            start_year -= 1
        carry = 0
        balance: VacationBalance | None = None
        for current in range(start_year, year + 1):
            row = rows_by_key.get((pid, current))
            entitled = row.entitled_days if row else DEFAULT_ANNUAL_VACATION_DAYS
            manual = row is not None and row.carried_over_days is not None
            carried = row.carried_over_days if manual and row else carry
            used = pending = 0
            birthday_used = False
            for absence in person_absences:
                days = _days_in_year(absence, current, holidays)
                if not days:
                    continue
                if absence.type == TYPE_ANIVERSARIO:
                    if absence.status == STATUS_APROVADA:
                        birthday_used = True
                    else:
                        pending += days
                    continue
                if absence.status == STATUS_APROVADA:
                    used += days
                else:
                    pending += days
            regular = entitled - BIRTHDAY_DAYS + carried - used
            remaining = regular + (0 if birthday_used else BIRTHDAY_DAYS)
            balance = VacationBalance(
                person_id=pid,
                year=current,
                entitled_days=entitled,
                carried_over_days=carried,
                carried_over_is_manual=manual,
                used_days=used + (BIRTHDAY_DAYS if birthday_used else 0),
                pending_days=pending,
                birthday_day_used=birthday_used,
                remaining_days=remaining,
            )
            # O dia de aniversário não transita; o saldo negativo também não.
            carry = max(0, regular)
        assert balance is not None
        result[pid] = balance
    return result
