"""Trabalhadores das empresas instaladoras e as suas formações.

Pessoas externas à Solcor (sem `Person` nem login), com dados pessoais de
identificação usados em fichas de obra, seguros e acessos a obra. Só quem tem
`installer.manage` (Chefe de Operações, Administrador) os vê e altera; o
repositório nunca guarda dados reais (só sintéticos nos testes).
"""
from __future__ import annotations

import datetime as dt
import uuid

from sqlalchemy import Boolean, Date, ForeignKey, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db import GUID, Base
from app.models.base import TimestampMixin, UUIDPk


class InstallerWorker(UUIDPk, TimestampMixin, Base):
    __tablename__ = "installer_workers"

    installer_id: Mapped[uuid.UUID] = mapped_column(
        GUID(), ForeignKey("installers.id", ondelete="CASCADE", name="fk_installer_worker_installer"), nullable=False, index=True
    )
    team_id: Mapped[uuid.UUID | None] = mapped_column(
        GUID(), ForeignKey("installer_teams.id", ondelete="SET NULL", name="fk_installer_worker_team"), nullable=True
    )
    full_name: Mapped[str] = mapped_column(String(256), nullable=False)
    job_title: Mapped[str] = mapped_column(String(128), nullable=False, default="")
    phone: Mapped[str | None] = mapped_column(String(64), nullable=True)
    email: Mapped[str | None] = mapped_column(String(320), nullable=True)
    citizen_card_number: Mapped[str | None] = mapped_column(String(32), nullable=True)
    citizen_card_expiry: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    nif: Mapped[str | None] = mapped_column(String(16), nullable=True)
    birth_date: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    social_security_number: Mapped[str | None] = mapped_column(String(32), nullable=True)
    notes: Mapped[str] = mapped_column(Text, nullable=False, default="")
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)

    trainings: Mapped[list[InstallerWorkerTraining]] = relationship(
        back_populates="worker",
        order_by="InstallerWorkerTraining.completed_on",
        lazy="selectin",
        cascade="all, delete-orphan",
    )


class InstallerWorkerTraining(UUIDPk, TimestampMixin, Base):
    __tablename__ = "installer_worker_trainings"

    worker_id: Mapped[uuid.UUID] = mapped_column(
        GUID(), ForeignKey("installer_workers.id", ondelete="CASCADE", name="fk_worker_training_worker"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(256), nullable=False)
    provider: Mapped[str] = mapped_column(String(256), nullable=False, default="")
    completed_on: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    expires_on: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    notes: Mapped[str] = mapped_column(Text, nullable=False, default="")

    worker: Mapped[InstallerWorker] = relationship(back_populates="trainings")
