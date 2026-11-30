from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

HEX_COLOR = r"^#[0-9a-fA-F]{6}$"


class AppearanceSettings(BaseModel):
    """Preferências visuais de uma pessoa. Tudo opcional: o que falta usa a
    predefinição da app. As cores são hexadecimais (#rrggbb); o browser
    deriva os tons com contraste garantido."""

    model_config = ConfigDict(extra="forbid")

    mode: Literal["light", "dark", "system"] = "system"
    palette: Literal["floresta", "areia", "ardosia", "verde", "contraste"] = "floresta"
    layout: Literal["atual", "compacta", "topo"] = "atual"
    font: Literal["sistema", "public_sans", "ibm_plex", "manrope"] = "sistema"
    text_size: Literal["normal", "grande"] = "normal"
    primary_color: str | None = Field(default=None, pattern=HEX_COLOR)
    structure_color: str | None = Field(default=None, pattern=HEX_COLOR)


class AppearanceRead(AppearanceSettings):
    saved: bool = False
