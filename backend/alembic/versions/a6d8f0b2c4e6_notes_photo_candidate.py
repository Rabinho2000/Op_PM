"""Armazenar temporariamente apenas a imagem candidata das notas iniciais.

Revision ID: a6d8f0b2c4e6
Revises: e8b0c2d4f6a1
"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa


revision: str = "a6d8f0b2c4e6"
down_revision: str | None = "e8b0c2d4f6a1"
branch_labels: str | None = None
depends_on: str | None = None


def upgrade() -> None:
    op.add_column("field_import_batches", sa.Column("photo_candidate_bytes", sa.LargeBinary(), nullable=True))
    op.create_index(
        "ix_field_import_batches_photo_candidate_created_at",
        "field_import_batches",
        ["created_at"],
        sqlite_where=sa.text("photo_candidate_bytes IS NOT NULL"),
        postgresql_where=sa.text("photo_candidate_bytes IS NOT NULL"),
    )


def downgrade() -> None:
    op.drop_index("ix_field_import_batches_photo_candidate_created_at", table_name="field_import_batches")
    op.drop_column("field_import_batches", "photo_candidate_bytes")
