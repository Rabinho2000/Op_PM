"""Layout FV (implantação de painéis) guardado por obra.

A ferramenta Solcor PV Layout corre num iframe isolado e guardava tudo no
browser (localStorage + IndexedDB). No Op_PM esse armazenamento é desviado
para aqui, por obra:

- `ProjectPvLayout`: as preferências e o estado aberto da ferramenta (as
  chaves `solcor-fv-*` que ela punha no localStorage), num JSON;
- `ProjectPvLayoutRecord`: cada layout da biblioteca da obra (o que a
  ferramenta punha no IndexedDB): estado, imagem de fundo e miniatura.
"""
from __future__ import annotations

import uuid

from sqlalchemy import BigInteger, Float, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base, GUID
from app.models.base import TimestampMixin, UUIDPk


class ProjectPvLayout(UUIDPk, TimestampMixin, Base):
    __tablename__ = "project_pv_layouts"

    project_id: Mapped[uuid.UUID] = mapped_column(
        GUID(), ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, unique=True
    )
    # JSON {chave: valor} das chaves `solcor-fv-*` da ferramenta.
    storage_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    updated_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        GUID(), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )


class ProjectPvLayoutRecord(UUIDPk, TimestampMixin, Base):
    __tablename__ = "project_pv_layout_records"
    __table_args__ = (
        UniqueConstraint("project_id", "record_id", name="uq_project_pv_layout_records_record"),
    )

    project_id: Mapped[uuid.UUID] = mapped_column(
        GUID(), ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # Identificador que a própria ferramenta dá ao layout.
    record_id: Mapped[str] = mapped_column(String(64), nullable=False)
    name: Mapped[str] = mapped_column(String(200), nullable=False, default="Projeto")
    modules: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    kwp: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    # `updated` da ferramenta (milissegundos desde 1970), para ordenar como ela.
    client_updated: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    state: Mapped[str] = mapped_column(Text, nullable=False, default="")
    # Imagem de fundo e miniatura como data: URL (JPEG gerado pela ferramenta).
    image: Mapped[str | None] = mapped_column(Text, nullable=True)
    thumb: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Restantes campos do registo, para não perder nada que a ferramenta acrescente.
    extra_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    updated_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        GUID(), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
