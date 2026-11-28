"""Material a enviar para obra organizado em grupos fixos.

Cria `project_material_group_status` ("Não se aplica" por projeto e grupo) e
as categorias de catálogo que faltavam para os grupos: Lastro, Quadros de
backup (Gateway), Carregadores VE, Quadros FV, Contadores de produção e Linha
de vida. Categorias que já existam (mesma chave normalizada) não são
duplicadas; artigos existentes não mudam de categoria.

Revision ID: e6b8c0d2f4a7
Revises: d5f7a9b1c3e4
"""
from __future__ import annotations

import unicodedata
from collections.abc import Sequence

import app.db
import sqlalchemy as sa
from alembic import op

revision: str = "e6b8c0d2f4a7"
down_revision: str | Sequence[str] | None = "d5f7a9b1c3e4"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_NEW_CATEGORIES: tuple[str, ...] = (
    "Lastro",
    "Quadros de backup (Gateway)",
    "Carregadores VE",
    "Quadros FV",
    "Contadores de produção",
    "Linha de vida",
)


def _key(value: str) -> str:
    """Mesma chave que `app.utils.text.alnum_casefold_key` (NFKD, casefold, alfanumérico)."""
    decomposed = unicodedata.normalize("NFKD", value).casefold()
    return "".join(char for char in decomposed if char.isalnum())


def _categories():
    return sa.table(
        "inventory_categories",
        sa.column("name", sa.String(64)),
        sa.column("normalized_key", sa.String(256)),
        sa.column("created_at", sa.DateTime(timezone=True)),
    )


def upgrade() -> None:
    op.create_table(
        "project_material_group_status",
        sa.Column("id", app.db.GUID(), nullable=False),
        sa.Column("project_id", app.db.GUID(), nullable=False),
        sa.Column("group_key", sa.String(length=32), nullable=False),
        sa.Column("not_applicable", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("updated_by_person_id", app.db.GUID(), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.ForeignKeyConstraint(["project_id"], ["projects.id"], name="fk_project_material_group_status_project"),
        sa.ForeignKeyConstraint(["updated_by_person_id"], ["people.id"], name="fk_project_material_group_status_person"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("project_id", "group_key", name="uq_project_material_group_status"),
    )
    op.create_index(
        "ix_project_material_group_status_project_id", "project_material_group_status", ["project_id"], unique=False
    )
    bind = op.get_bind()
    table = _categories()
    existing = {row[0] for row in bind.execute(sa.select(table.c.normalized_key)).all()}
    for name in _NEW_CATEGORIES:
        if _key(name) not in existing:
            bind.execute(table.insert().values(name=name, normalized_key=_key(name), created_at=sa.func.now()))


def downgrade() -> None:
    bind = op.get_bind()
    table = _categories()
    items = sa.table("inventory_items", sa.column("category", sa.String(64)))
    used = {row[0] for row in bind.execute(sa.select(items.c.category).where(items.c.category.isnot(None))).all()}
    for name in _NEW_CATEGORIES:
        if name not in used:
            bind.execute(table.delete().where(table.c.normalized_key == _key(name)))
    op.drop_index("ix_project_material_group_status_project_id", table_name="project_material_group_status")
    op.drop_table("project_material_group_status")
