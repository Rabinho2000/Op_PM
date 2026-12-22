from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

HEX_COLOR = r"^#[0-9a-fA-F]{6}$"

FontId = Literal[
    "sistema",
    "public_sans",
    "ibm_plex",
    "manrope",
    "inter",
    "roboto",
    "open_sans",
    "lato",
    "source_sans",
    "nunito_sans",
    "work_sans",
    "dm_sans",
    "montserrat",
    "poppins",
    "archivo",
    "merriweather",
    "source_serif",
]
PaletteId = Literal["floresta", "areia", "ardosia", "verde", "contraste"]
OptionalHex = Annotated[str | None, Field(default=None, pattern=HEX_COLOR)]

MAX_CUSTOM_THEMES = 12


class ElementColors(BaseModel):
    """Cores por elemento da interface, para um modo. O que falta usa a paleta."""

    model_config = ConfigDict(extra="forbid")

    secondary: OptionalHex
    page: OptionalHex
    sidebar: OptionalHex
    topbar: OptionalHex
    card: OptionalHex
    table_head: OptionalHex
    table: OptionalHex
    button: OptionalHex
    text: OptionalHex
    text_muted: OptionalHex
    border: OptionalHex
    active: OptionalHex
    hover: OptionalHex


class ModeColors(BaseModel):
    """Claro e escuro guardam-se à parte: um fundo claro não serve o modo escuro."""

    model_config = ConfigDict(extra="forbid")

    light: ElementColors = Field(default_factory=ElementColors)
    dark: ElementColors = Field(default_factory=ElementColors)


class ThemeStyle(BaseModel):
    """O que um tema guarda: paleta base, cores e tipos de letra."""

    model_config = ConfigDict(extra="forbid")

    palette: PaletteId = "floresta"
    font: FontId = "sistema"
    # Letra dos títulos; "igual" = a mesma do texto.
    heading_font: FontId | Literal["igual"] = "igual"
    primary_color: str | None = Field(default=None, pattern=HEX_COLOR)
    structure_color: str | None = Field(default=None, pattern=HEX_COLOR)
    colors: ModeColors = Field(default_factory=ModeColors)


class CustomTheme(ThemeStyle):
    id: Annotated[str, StringConstraints(pattern=r"^[a-z0-9-]{1,40}$")]
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)]


class AppearanceSettings(ThemeStyle):
    """Preferências visuais de uma pessoa. Tudo opcional: o que falta usa a
    predefinição da app. As cores são hexadecimais (#rrggbb); o browser
    deriva os tons com contraste garantido."""

    mode: Literal["light", "dark", "system"] = "system"
    layout: Literal["atual", "compacta", "topo"] = "atual"
    text_size: Literal["normal", "grande"] = "normal"
    custom_themes: list[CustomTheme] = Field(default_factory=list, max_length=MAX_CUSTOM_THEMES)

    @model_validator(mode="after")
    def _unique_theme_ids(self) -> AppearanceSettings:
        ids = [theme.id for theme in self.custom_themes]
        if len(ids) != len(set(ids)):
            raise ValueError("Dois temas personalizados têm o mesmo identificador.")
        return self


class AppearanceRead(AppearanceSettings):
    saved: bool = False
