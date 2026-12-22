"""Saldo anual de férias por pessoa (ajustes do Chefe de Operações).

O saldo é calculado a partir das férias aprovadas (ver
app/services/vacation_balances.py). Esta tabela só guarda o que não se pode
deduzir: os dias a que a pessoa tem direito nesse ano (23 por omissão, dos
quais 1 é o dia de aniversário) e, se o Chefe quiser fixá-los, os dias
transitados do ano anterior (vazio = calculados automaticamente).
"""
from __future__ import annotations

import uuid

from sqlalchemy import ForeignKey, Integer, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base, GUID
from app.models.base import TimestampMixin, UUIDPk

DEFAULT_ANNUAL_VACATION_DAYS = 23
BIRTHDAY_DAYS = 1


class VacationYearBalance(UUIDPk, TimestampMixin, Base):
    __tablename__ = "vacation_year_balances"
    __table_args__ = (UniqueConstraint("person_id", "year", name="uq_vacation_year_balance"),)

    person_id: Mapped[uuid.UUID] = mapped_column(
        GUID(), ForeignKey("people.id", ondelete="CASCADE", name="fk_vacation_balance_person"), nullable=False, index=True
    )
    year: Mapped[int] = mapped_column(Integer, nullable=False)
    entitled_days: Mapped[int] = mapped_column(Integer, nullable=False, default=DEFAULT_ANNUAL_VACATION_DAYS)
    carried_over_days: Mapped[int | None] = mapped_column(Integer, nullable=True)
    note: Mapped[str] = mapped_column(Text, nullable=False, default="")
    updated_by_person_id: Mapped[uuid.UUID | None] = mapped_column(
        GUID(), ForeignKey("people.id", ondelete="SET NULL", name="fk_vacation_balance_updated_by"), nullable=True
    )
