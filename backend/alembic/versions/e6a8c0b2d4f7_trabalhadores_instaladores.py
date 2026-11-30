"""Trabalhadores das empresas instaladoras e formações.

Revision ID: e6a8c0b2d4f7
Revises: d4f6b8a0c2e5
"""
from __future__ import annotations

from collections.abc import Sequence

import app.db
import sqlalchemy as sa
from alembic import op

revision: str = "e6a8c0b2d4f7"
down_revision: str | Sequence[str] | None = "d4f6b8a0c2e5"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _timestamps() -> list[sa.Column]:
    return [
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("CURRENT_TIMESTAMP"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.text("CURRENT_TIMESTAMP"), nullable=False),
    ]


def upgrade() -> None:
    op.create_table(
        "installer_workers",
        sa.Column("id", app.db.GUID(), nullable=False),
        sa.Column("installer_id", app.db.GUID(), nullable=False),
        sa.Column("team_id", app.db.GUID(), nullable=True),
        sa.Column("full_name", sa.String(length=256), nullable=False),
        sa.Column("job_title", sa.String(length=128), nullable=False),
        sa.Column("phone", sa.String(length=64), nullable=True),
        sa.Column("email", sa.String(length=320), nullable=True),
        sa.Column("citizen_card_number", sa.String(length=32), nullable=True),
        sa.Column("citizen_card_expiry", sa.Date(), nullable=True),
        sa.Column("nif", sa.String(length=16), nullable=True),
        sa.Column("birth_date", sa.Date(), nullable=True),
        sa.Column("social_security_number", sa.String(length=32), nullable=True),
        sa.Column("notes", sa.Text(), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False),
        *_timestamps(),
        sa.ForeignKeyConstraint(["installer_id"], ["installers.id"], name="fk_installer_worker_installer", ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["team_id"], ["installer_teams.id"], name="fk_installer_worker_team", ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_installer_workers_installer_id", "installer_workers", ["installer_id"])
    op.create_table(
        "installer_worker_trainings",
        sa.Column("id", app.db.GUID(), nullable=False),
        sa.Column("worker_id", app.db.GUID(), nullable=False),
        sa.Column("name", sa.String(length=256), nullable=False),
        sa.Column("provider", sa.String(length=256), nullable=False),
        sa.Column("completed_on", sa.Date(), nullable=True),
        sa.Column("expires_on", sa.Date(), nullable=True),
        sa.Column("notes", sa.Text(), nullable=False),
        *_timestamps(),
        sa.ForeignKeyConstraint(["worker_id"], ["installer_workers.id"], name="fk_worker_training_worker", ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_installer_worker_trainings_worker_id", "installer_worker_trainings", ["worker_id"])


def downgrade() -> None:
    op.drop_index("ix_installer_worker_trainings_worker_id", table_name="installer_worker_trainings")
    op.drop_table("installer_worker_trainings")
    op.drop_index("ix_installer_workers_installer_id", table_name="installer_workers")
    op.drop_table("installer_workers")
