"""Grupos do material a enviar marcados como "Não se aplica" num projeto
(ex.: obra sem baterias). Um registo por projeto e grupo."""
from __future__ import annotations

import datetime as dt
import uuid

from sqlalchemy import Boolean, DateTime, ForeignKey, String, UniqueConstraint, func
from sqlalchemy.orm import Mapped, mapped_column

from app.db import GUID, Base
from app.models.base import UUIDPk


class ProjectMaterialGroupStatus(UUIDPk, Base):
    __tablename__ = "project_material_group_status"
    __table_args__ = (UniqueConstraint("project_id", "group_key", name="uq_project_material_group_status"),)

    project_id: Mapped[uuid.UUID] = mapped_column(GUID(), ForeignKey("projects.id"), nullable=False, index=True)
    group_key: Mapped[str] = mapped_column(String(32), nullable=False)
    not_applicable: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    updated_by_person_id: Mapped[uuid.UUID | None] = mapped_column(GUID(), ForeignKey("people.id"), nullable=True)
    updated_at: Mapped[dt.datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )
