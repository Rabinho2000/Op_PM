"""Faturação por marco de cada obra (% do preço de venda, do contrato).

Revision ID: d7a9b1c3e5f8
Revises: c6f8a0b2d4e7
"""
from __future__ import annotations

from collections.abc import Sequence

import app.db
import sqlalchemy as sa
from alembic import op

revision: str = "d7a9b1c3e5f8"
down_revision: str | Sequence[str] | None = "c6f8a0b2d4e7"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "project_payment_terms",
        sa.Column("id", app.db.GUID(), nullable=False),
        sa.Column("project_id", app.db.GUID(), nullable=False),
        sa.Column("adjudicacao_pct", sa.Numeric(5, 2), nullable=False),
        sa.Column("entrada_obra_pct", sa.Numeric(5, 2), nullable=False),
        sa.Column("fim_obra_pct", sa.Numeric(5, 2), nullable=False),
        sa.Column("certificado_final_pct", sa.Numeric(5, 2), nullable=False),
        sa.Column("source", sa.String(length=16), nullable=False),
        sa.Column("file_name", sa.String(length=255), nullable=False),
        sa.Column("updated_by_person_id", app.db.GUID(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.ForeignKeyConstraint(["project_id"], ["projects.id"], name="fk_project_payment_terms_project", ondelete="CASCADE"),
        sa.ForeignKeyConstraint(
            ["updated_by_person_id"], ["people.id"], name="fk_project_payment_terms_person", ondelete="SET NULL"
        ),
        sa.CheckConstraint("source IN ('manual', 'contrato')", name="ck_project_payment_terms_source"),
        sa.UniqueConstraint("project_id", name="uq_project_payment_terms_project"),
    )


def downgrade() -> None:
    op.drop_table("project_payment_terms")
