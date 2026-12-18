"""Add parent links for hierarchical inventory categories.

Revision ID: c8d2f4a6b0e1
Revises: b7e9c1d3f5a8
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "c8d2f4a6b0e1"
down_revision: str | Sequence[str] | None = "b7e9c1d3f5a8"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_PARENT_FK = "fk_inventory_categories_parent_name_inventory_categories"


def upgrade() -> None:
    with op.batch_alter_table("inventory_categories", schema=None) as batch_op:
        batch_op.add_column(sa.Column("parent_name", sa.String(length=64), nullable=True))
        batch_op.create_foreign_key(
            _PARENT_FK,
            "inventory_categories",
            ["parent_name"],
            ["name"],
            ondelete="RESTRICT",
        )


def downgrade() -> None:
    with op.batch_alter_table("inventory_categories", schema=None) as batch_op:
        batch_op.drop_constraint(_PARENT_FK, type_="foreignkey")
        batch_op.drop_column("parent_name")
