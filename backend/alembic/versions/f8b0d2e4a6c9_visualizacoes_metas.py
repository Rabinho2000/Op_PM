"""Visualizações configuráveis (gráficos) na página de metas.

Revision ID: f8b0d2e4a6c9
Revises: e6a8c0b2d4f7
"""
from __future__ import annotations

from collections.abc import Sequence

import app.db
import sqlalchemy as sa
from alembic import op

revision: str = "f8b0d2e4a6c9"
down_revision: str | Sequence[str] | None = "e6a8c0b2d4f7"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "goal_charts",
        sa.Column("id", app.db.GUID(), nullable=False),
        sa.Column("title", sa.String(length=160), nullable=False),
        sa.Column("chart_type", sa.String(length=16), nullable=False),
        sa.Column("metric", sa.String(length=16), nullable=False),
        sa.Column("group_by", sa.String(length=32), nullable=False),
        sa.Column("filters", sa.JSON(), nullable=False),
        sa.Column("sort_order", sa.Integer(), nullable=False),
        sa.Column("created_by_person_id", app.db.GUID(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("CURRENT_TIMESTAMP"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.text("CURRENT_TIMESTAMP"), nullable=False),
        sa.CheckConstraint("chart_type IN ('bar', 'line', 'scatter', 'pie')", name="ck_goal_chart_type"),
        sa.CheckConstraint("metric IN ('projects', 'kwp')", name="ck_goal_chart_metric"),
        sa.CheckConstraint(
            "group_by IN ('lifecycle_status', 'construction_year', 'installer', 'pm')", name="ck_goal_chart_group_by"
        ),
        sa.ForeignKeyConstraint(["created_by_person_id"], ["people.id"], name="fk_goal_chart_created_by", ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
    )


def downgrade() -> None:
    op.drop_table("goal_charts")
