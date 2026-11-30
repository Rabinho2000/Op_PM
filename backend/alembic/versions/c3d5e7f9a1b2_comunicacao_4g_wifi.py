"""Comunicação do sistema com a cloud: 4G (nº e operadora) ou Wi-Fi (rede e
palavra-passe cifrada).

Revision ID: c3d5e7f9a1b2
Revises: b2c4d6e8f0a1
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "c3d5e7f9a1b2"
down_revision: str | Sequence[str] | None = "b2c4d6e8f0a1"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_COLUMNS = (
    ("connection_type", sa.String(16)),
    ("mobile_phone_number", sa.String(64)),
    ("mobile_operator", sa.String(128)),
    ("wifi_ssid", sa.String(256)),
    ("wifi_password_encrypted", sa.Text()),
)


def upgrade() -> None:
    with op.batch_alter_table("project_communication_data") as batch:
        for name, type_ in _COLUMNS:
            batch.add_column(sa.Column(name, type_, nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("project_communication_data") as batch:
        for name, _type in reversed(_COLUMNS):
            batch.drop_column(name)
