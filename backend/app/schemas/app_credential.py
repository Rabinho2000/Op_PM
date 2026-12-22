from __future__ import annotations

import datetime as dt
import uuid

from pydantic import BaseModel, ConfigDict, Field, field_validator


def _clean_url(value: str | None) -> str | None:
    """Só aceita endereços web: sem esquema assume https://; `javascript:` e
    outros esquemas são recusados (o endereço vira um link na página)."""
    if value is None:
        return None
    value = value.strip()
    if not value:
        return None
    lower = value.lower()
    if lower.startswith(("http://", "https://")):
        return value
    if ":" in lower.split("/", 1)[0] and not lower.split("/", 1)[0].split(":", 1)[1].isdigit():
        raise ValueError("Endereço inválido.")
    return f"https://{value}"


def _blank_to_none(value: str | None) -> str | None:
    if value is None:
        return None
    value = value.strip()
    return value or None


class AppCredentialRead(BaseModel):
    id: uuid.UUID
    name: str
    url: str | None = None
    username: str | None = None
    email: str | None = None
    notes: str | None = None
    has_password: bool
    updated_at: dt.datetime | None = None
    updated_by_name: str | None = None


class AppCredentialCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=200)
    url: str | None = Field(default=None, max_length=500)
    username: str | None = Field(default=None, max_length=256)
    email: str | None = Field(default=None, max_length=320)
    notes: str | None = Field(default=None, max_length=2000)
    password: str | None = Field(default=None, max_length=512)

    @field_validator("url")
    @classmethod
    def _url(cls, value: str | None) -> str | None:
        return _clean_url(value)

    @field_validator("username", "email", "notes")
    @classmethod
    def _blank(cls, value: str | None) -> str | None:
        return _blank_to_none(value)

    @field_validator("name")
    @classmethod
    def _name(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("Nome obrigatório.")
        return value


class AppCredentialUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(default=None, min_length=1, max_length=200)
    url: str | None = Field(default=None, max_length=500)
    username: str | None = Field(default=None, max_length=256)
    email: str | None = Field(default=None, max_length=320)
    notes: str | None = Field(default=None, max_length=2000)
    # Ausente = manter. String vazia ou null = remover a password.
    password: str | None = Field(default=None, max_length=512)

    @field_validator("url")
    @classmethod
    def _url(cls, value: str | None) -> str | None:
        return _clean_url(value)

    @field_validator("username", "email", "notes")
    @classmethod
    def _blank(cls, value: str | None) -> str | None:
        return _blank_to_none(value)

    @field_validator("name")
    @classmethod
    def _name(cls, value: str | None) -> str | None:
        if value is None:
            return None
        value = value.strip()
        if not value:
            raise ValueError("Nome obrigatório.")
        return value


class AppCredentialReveal(BaseModel):
    id: uuid.UUID
    password: str


class AppCredentialHistoryRead(BaseModel):
    action: str
    detail: str | None = None
    person_name: str | None = None
    created_at: dt.datetime
