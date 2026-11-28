"""Fotografia de perfil de cada pessoa (carregada ou trazida da Microsoft).

Guardada na base de dados: a imagem chega já reduzida pelo browser (até
256 px), por isso é pequena e acompanha a conta sem precisar de disco."""
from __future__ import annotations

import uuid

from sqlalchemy import ForeignKey, LargeBinary, String
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base, GUID
from app.models.base import TimestampMixin, UUIDPk


class UserProfilePhoto(UUIDPk, TimestampMixin, Base):
    __tablename__ = "user_profile_photos"

    user_id: Mapped[uuid.UUID] = mapped_column(
        GUID(), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, unique=True
    )
    content_type: Mapped[str] = mapped_column(String(32), nullable=False)
    # "upload" (escolhida pela pessoa) ou "microsoft" (fotografia da conta Microsoft).
    source: Mapped[str] = mapped_column(String(16), nullable=False, default="upload")
    data: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
