"""Estado da sincronização dos eventos do planeamento com o Outlook.

Revision ID: a1b3c5d7e9f2
Revises: f8b0d2e4a6c9
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "a1b3c5d7e9f2"
down_revision: str | Sequence[str] | None = "f8b0d2e4a6c9"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("calendar_events") as batch:
        batch.add_column(sa.Column("graph_sync_status", sa.String(length=16), nullable=True))
        batch.add_column(sa.Column("graph_sync_error", sa.String(length=500), nullable=True))
        batch.add_column(sa.Column("graph_synced_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("calendar_events") as batch:
        batch.drop_column("graph_synced_at")
        batch.drop_column("graph_sync_error")
        batch.drop_column("graph_sync_status")
