"""Credenciais de acesso às aplicações que a empresa usa (introdução manual).

A password é guardada cifrada (`password_encrypted`, token Fernet de
`app/security/secret_box.py`), nunca em claro. Remoção lógica: ao remover,
a password é apagada e o registo fica só para o histórico.
"""
from __future__ import annotations

import datetime as dt
import uuid

from sqlalchemy import DateTime, ForeignKey, String, Text, func
from sqlalchemy.orm import Mapped, mapped_column

from app.db import GUID, Base
from app.models.base import TimestampMixin, UUIDPk


class AppCredential(UUIDPk, TimestampMixin, Base):
    __tablename__ = "app_credentials"

    name: Mapped[str] = mapped_column(String(200), nullable=False)
    url: Mapped[str | None] = mapped_column(String(500), nullable=True)
    username: Mapped[str | None] = mapped_column(String(256), nullable=True)
    email: Mapped[str | None] = mapped_column(String(320), nullable=True)
    password_encrypted: Mapped[str | None] = mapped_column(Text, nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    updated_by_person_id: Mapped[uuid.UUID | None] = mapped_column(GUID(), ForeignKey("people.id"), nullable=True)
    deleted_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    deleted_by_person_id: Mapped[uuid.UUID | None] = mapped_column(GUID(), ForeignKey("people.id"), nullable=True)


class AppCredentialHistory(UUIDPk, Base):
    """Auditoria append-only: criação, alterações, revelações e remoção.
    Nunca guarda a password, só que mudou ou que foi vista."""

    __tablename__ = "app_credential_history"

    credential_id: Mapped[uuid.UUID] = mapped_column(
        GUID(), ForeignKey("app_credentials.id"), nullable=False, index=True
    )
    # created | updated | password_changed | password_removed | revealed | deleted
    action: Mapped[str] = mapped_column(String(32), nullable=False)
    detail: Mapped[str | None] = mapped_column(String(500), nullable=True)
    person_id: Mapped[uuid.UUID | None] = mapped_column(GUID(), ForeignKey("people.id"), nullable=True)
    created_at: Mapped[dt.datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
