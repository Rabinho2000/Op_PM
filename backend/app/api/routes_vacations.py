"""Saldo anual de férias e aniversários (calendário de férias).

- GET  /api/vacations/balances?year=      saldos (todos com absence.view_all/approve; o próprio com view_own)
- PUT  /api/vacations/balances/{person_id}/{year}   ajuste do Chefe (absence.manage_all)
- GET  /api/vacations/birthdays            aniversários (dia e mês) das pessoas ativas com conta na app
- PUT  /api/vacations/people/{person_id}/birth-date  data de aniversário (absence.manage_all)
"""
from __future__ import annotations

import datetime as dt
import uuid

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from app.db import get_db
from app.models.identity import User
from app.models.people import Person
from app.models.vacation_balance import BIRTHDAY_DAYS, VacationYearBalance
from app.security.current_user import get_auth_context
from app.security.perm import Perm
from app.security.permissions import AuthContext, can_approve_absence
from app.services.vacation_balances import compute_balances

router = APIRouter(prefix="/api/vacations", tags=["vacations"])


class VacationBalanceRead(BaseModel):
    person_id: uuid.UUID
    display_name: str
    year: int
    entitled_days: int
    birthday_days: int
    carried_over_days: int
    carried_over_is_manual: bool
    used_days: int
    pending_days: int
    birthday_day_used: bool
    remaining_days: int
    note: str
    # Dia e mês do aniversário (nunca o ano).
    birthday_month: int | None
    birthday_day: int | None


class VacationBalanceUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    entitled_days: int = Field(ge=0, le=60)
    # Vazio = calculado automaticamente a partir do saldo do ano anterior.
    carried_over_days: int | None = Field(default=None, ge=0, le=60)
    note: str = Field(default="", max_length=500)


class BirthdayRead(BaseModel):
    person_id: uuid.UUID
    display_name: str
    month: int
    day: int


class BirthDateUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    birth_date: dt.date | None


def _sees_everyone(ctx: AuthContext) -> bool:
    return ctx.has_permission(Perm.ABSENCE_VIEW_ALL) or can_approve_absence(ctx)


def _app_people(db: Session) -> list[Person]:
    """Pessoas ativas com conta ativa na app (os colaboradores)."""
    return (
        db.query(Person)
        .join(User, User.person_id == Person.id)
        .filter(Person.is_active.is_(True), User.is_active.is_(True))
        .order_by(Person.display_name)
        .distinct()
        .all()
    )


def _require_manage(ctx: AuthContext) -> None:
    if not ctx.has_permission(Perm.ABSENCE_MANAGE_ALL):
        raise HTTPException(status_code=403, detail="Só o Chefe de Operações pode alterar saldos e aniversários.")


@router.get("/balances", response_model=list[VacationBalanceRead])
def list_balances(
    year: int | None = None,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> list[VacationBalanceRead]:
    year = year or dt.date.today().year
    if _sees_everyone(ctx):
        people = _app_people(db)
    elif ctx.has_permission(Perm.ABSENCE_VIEW_OWN) and ctx.person_id is not None:
        people = [p for p in [db.get(Person, ctx.person_id)] if p is not None]
    else:
        raise HTTPException(status_code=403, detail="Sem permissão para ver saldos de férias.")
    balances = compute_balances(db, [p.id for p in people], year)
    notes = dict(
        db.query(VacationYearBalance.person_id, VacationYearBalance.note)
        .filter(VacationYearBalance.year == year, VacationYearBalance.person_id.in_([p.id for p in people]))
        .all()
    )
    return [
        VacationBalanceRead(
            person_id=p.id,
            display_name=p.display_name,
            year=year,
            entitled_days=balances[p.id].entitled_days,
            birthday_days=BIRTHDAY_DAYS,
            carried_over_days=balances[p.id].carried_over_days,
            carried_over_is_manual=balances[p.id].carried_over_is_manual,
            used_days=balances[p.id].used_days,
            pending_days=balances[p.id].pending_days,
            birthday_day_used=balances[p.id].birthday_day_used,
            remaining_days=balances[p.id].remaining_days,
            note=notes.get(p.id, ""),
            birthday_month=p.birth_date.month if p.birth_date else None,
            birthday_day=p.birth_date.day if p.birth_date else None,
        )
        for p in people
    ]


@router.put("/balances/{person_id}/{year}", response_model=VacationBalanceRead)
def update_balance(
    person_id: uuid.UUID,
    year: int,
    body: VacationBalanceUpdate,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> VacationBalanceRead:
    _require_manage(ctx)
    if not 2000 <= year <= 2100:
        raise HTTPException(status_code=422, detail="Ano inválido.")
    person = db.get(Person, person_id)
    if person is None:
        raise HTTPException(status_code=404, detail="Pessoa não encontrada.")
    row = db.query(VacationYearBalance).filter_by(person_id=person_id, year=year).one_or_none()
    if row is None:
        row = VacationYearBalance(person_id=person_id, year=year)
        db.add(row)
    row.entitled_days = body.entitled_days
    row.carried_over_days = body.carried_over_days
    row.note = body.note.strip()
    row.updated_by_person_id = ctx.person_id
    db.commit()
    return next(item for item in list_balances(year=year, db=db, ctx=ctx) if item.person_id == person_id)


@router.get("/birthdays", response_model=list[BirthdayRead])
def list_birthdays(
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> list[BirthdayRead]:
    if not (_sees_everyone(ctx) or ctx.has_permission(Perm.ABSENCE_VIEW_OWN)):
        raise HTTPException(status_code=403, detail="Sem permissão para ver o calendário de férias.")
    return [
        BirthdayRead(person_id=p.id, display_name=p.display_name, month=p.birth_date.month, day=p.birth_date.day)
        for p in _app_people(db)
        if p.birth_date is not None
    ]


@router.put("/people/{person_id}/birth-date", response_model=BirthdayRead | None)
def set_birth_date(
    person_id: uuid.UUID,
    body: BirthDateUpdate,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> BirthdayRead | None:
    _require_manage(ctx)
    person = db.get(Person, person_id)
    if person is None:
        raise HTTPException(status_code=404, detail="Pessoa não encontrada.")
    person.birth_date = body.birth_date
    db.commit()
    if person.birth_date is None:
        return None
    return BirthdayRead(person_id=person.id, display_name=person.display_name, month=person.birth_date.month, day=person.birth_date.day)
