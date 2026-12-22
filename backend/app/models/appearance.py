"""Aparência escolhida por cada pessoa (modo, formatação, letra, tamanho do
texto e cores). Só afeta a própria conta; acompanha-a em qualquer browser."""
from __future__ import annotations

import uuid

from sqlalchemy import ForeignKey, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base, GUID
from app.models.base import TimestampMixin, UUIDPk


class UserAppearancePreference(UUIDPk, TimestampMixin, Base):
    __tablename__ = "appearance_preferences"

    user_id: Mapped[uuid.UUID] = mapped_column(
        GUID(), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, unique=True
    )
    # JSON validado por `AppearanceSettings` (app/schemas/appearance.py).
    settings: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
