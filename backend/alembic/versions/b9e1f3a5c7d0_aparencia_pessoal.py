"""Aparência pessoal: tabela `appearance_preferences` (uma linha por conta).

Revision ID: b9e1f3a5c7d0
Revises: a8d0e2f4b6c9
"""
from __future__ import annotations

from collections.abc import Sequence

import app.db
import sqlalchemy as sa
from alembic import op

revision: str = "b9e1f3a5c7d0"
down_revision: str | Sequence[str] | None = "a8d0e2f4b6c9"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "appearance_preferences",
        sa.Column("id", app.db.GUID(), nullable=False),
        sa.Column("user_id", app.db.GUID(), nullable=False),
        sa.Column("settings", sa.Text(), nullable=False, server_default="{}"),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], name="fk_appearance_preferences_user", ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id", name="uq_appearance_preferences_user"),
    )


def downgrade() -> None:
    op.drop_table("appearance_preferences")
