"""Schemas das cores globais de PMs e instaladores."""
from __future__ import annotations

import uuid
from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field

from app.schemas.appearance import HEX_COLOR

EntityKind = Literal["person", "installer"]
HexColor = Annotated[str, Field(pattern=HEX_COLOR), AfterValidator(str.lower)]


class EntityColorWrite(BaseModel):
    """`text` e `border` nulos = automáticos (o browser garante a leitura)."""

    model_config = ConfigDict(extra="forbid")

    background: HexColor
    text: HexColor | None = None
    border: HexColor | None = None


class EntityColorRead(EntityColorWrite):
    kind: EntityKind
    id: uuid.UUID
    # Só vai preenchido quando quem pede já pode ver este nome. Serve as vistas
    # que recebem o nome sem o identificador.
    name: str | None = None


class EntityColorTarget(BaseModel):
    """PM ou instalador que pode receber uma cor (ecrã de gestão)."""

    kind: EntityKind
    id: uuid.UUID
    name: str
    is_active: bool
