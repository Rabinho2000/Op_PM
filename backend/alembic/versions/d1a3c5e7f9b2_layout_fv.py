"""Layout FV por obra: `project_pv_layouts` e `project_pv_layout_records`.

Revision ID: d1a3c5e7f9b2
Revises: c0f2a4b6d8e1
"""
from __future__ import annotations

from collections.abc import Sequence

import app.db
import sqlalchemy as sa
from alembic import op

revision: str = "d1a3c5e7f9b2"
down_revision: str | Sequence[str] | None = "c0f2a4b6d8e1"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _timestamps() -> list[sa.Column]:
    return [
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    ]


def upgrade() -> None:
    op.create_table(
        "project_pv_layouts",
        sa.Column("id", app.db.GUID(), nullable=False),
        sa.Column("project_id", app.db.GUID(), nullable=False),
        sa.Column("storage_json", sa.Text(), nullable=False, server_default="{}"),
        sa.Column("updated_by_user_id", app.db.GUID(), nullable=True),
        *_timestamps(),
        sa.ForeignKeyConstraint(
            ["project_id"], ["projects.id"], name="fk_project_pv_layouts_project", ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["updated_by_user_id"], ["users.id"], name="fk_project_pv_layouts_user", ondelete="SET NULL"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("project_id", name="uq_project_pv_layouts_project"),
    )
    op.create_table(
        "project_pv_layout_records",
        sa.Column("id", app.db.GUID(), nullable=False),
        sa.Column("project_id", app.db.GUID(), nullable=False),
        sa.Column("record_id", sa.String(length=64), nullable=False),
        sa.Column("name", sa.String(length=200), nullable=False, server_default="Projeto"),
        sa.Column("modules", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("kwp", sa.Float(), nullable=False, server_default="0"),
        sa.Column("client_updated", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("state", sa.Text(), nullable=False, server_default=""),
        sa.Column("image", sa.Text(), nullable=True),
        sa.Column("thumb", sa.Text(), nullable=True),
        sa.Column("extra_json", sa.Text(), nullable=False, server_default="{}"),
        sa.Column("updated_by_user_id", app.db.GUID(), nullable=True),
        *_timestamps(),
        sa.ForeignKeyConstraint(
            ["project_id"], ["projects.id"], name="fk_project_pv_layout_records_project", ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["updated_by_user_id"], ["users.id"], name="fk_project_pv_layout_records_user", ondelete="SET NULL"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("project_id", "record_id", name="uq_project_pv_layout_records_record"),
    )
    op.create_index(
        "ix_project_pv_layout_records_project_id", "project_pv_layout_records", ["project_id"]
    )


def downgrade() -> None:
    op.drop_index("ix_project_pv_layout_records_project_id", table_name="project_pv_layout_records")
    op.drop_table("project_pv_layout_records")
    op.drop_table("project_pv_layouts")
