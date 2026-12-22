"""Cores globais de PMs e instaladores (iguais para toda a gente).

Uma linha por pessoa ou instalador com cor própria; sem linha, a interface usa
a cor original (derivada do nome). As preferências pessoais ficam noutra
tabela (`app/models/appearance.py`)."""
from __future__ import annotations

import uuid

from sqlalchemy import CheckConstraint, ForeignKey, String
from sqlalchemy.orm import Mapped, mapped_column

from app.db import GUID, Base
from app.models.base import TimestampMixin, UUIDPk


class EntityColor(UUIDPk, TimestampMixin, Base):
    __tablename__ = "entity_colors"
    __table_args__ = (
        CheckConstraint(
            "(person_id IS NULL AND installer_id IS NOT NULL) OR (person_id IS NOT NULL AND installer_id IS NULL)",
            name="ck_entity_colors_one_target",
        ),
    )

    person_id: Mapped[uuid.UUID | None] = mapped_column(
        GUID(), ForeignKey("people.id", ondelete="CASCADE", name="fk_entity_colors_person"), nullable=True, unique=True
    )
    installer_id: Mapped[uuid.UUID | None] = mapped_column(
        GUID(),
        ForeignKey("installers.id", ondelete="CASCADE", name="fk_entity_colors_installer"),
        nullable=True,
        unique=True,
    )
    background: Mapped[str] = mapped_column(String(7), nullable=False)
    # Nulos = automáticos: o browser escolhe um texto legível e um contorno discreto.
    text: Mapped[str | None] = mapped_column(String(7), nullable=True)
    border: Mapped[str | None] = mapped_column(String(7), nullable=True)
    updated_by_person_id: Mapped[uuid.UUID | None] = mapped_column(
        GUID(), ForeignKey("people.id", ondelete="SET NULL", name="fk_entity_colors_updated_by"), nullable=True
    )
