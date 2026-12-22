"""Relatório semanal/mensal: permissões `reports.view_all` (Chefe e Admin) e
`reports.view_own` (PMs).

Revision ID: a8d0e2f4b6c9
Revises: f7c9d1e3a5b8
"""
from __future__ import annotations

import uuid
from collections.abc import Sequence

import app.db
import sqlalchemy as sa
from alembic import op

revision: str = "a8d0e2f4b6c9"
down_revision: str | Sequence[str] | None = "f7c9d1e3a5b8"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_PERMISSIONS = (
    ("reports.view_all", "Ver o relatório semanal/mensal de todos os PMs"),
    ("reports.view_own", "Ver o próprio relatório semanal/mensal"),
)
_ROLE_GRANTS = {
    "reports.view_all": ("administrador", "admin", "chefe_operacoes"),
    "reports.view_own": ("administrador", "admin", "project_manager"),
}


def _tables():
    permissions = sa.table(
        "permissions",
        sa.column("id", app.db.GUID()),
        sa.column("code", sa.String(128)),
        sa.column("description", sa.String(512)),
        sa.column("created_at", sa.DateTime(timezone=True)),
        sa.column("updated_at", sa.DateTime(timezone=True)),
    )
    roles = sa.table("roles", sa.column("id", app.db.GUID()), sa.column("code", sa.String(64)))
    role_permissions = sa.table(
        "role_permissions",
        sa.column("id", app.db.GUID()),
        sa.column("role_id", app.db.GUID()),
        sa.column("permission_id", app.db.GUID()),
        sa.column("created_at", sa.DateTime(timezone=True)),
        sa.column("updated_at", sa.DateTime(timezone=True)),
    )
    return permissions, roles, role_permissions


def upgrade() -> None:
    bind = op.get_bind()
    permissions, roles, role_permissions = _tables()
    ids: dict[str, uuid.UUID] = {}
    for code, description in _PERMISSIONS:
        row = bind.execute(sa.select(permissions.c.id).where(permissions.c.code == code)).first()
        if row is not None:
            ids[code] = row[0]
            continue
        ids[code] = uuid.uuid4()
        bind.execute(
            permissions.insert().values(
                id=ids[code], code=code, description=description, created_at=sa.func.now(), updated_at=sa.func.now()
            )
        )
    for code, role_codes in _ROLE_GRANTS.items():
        for role_code in role_codes:
            role = bind.execute(sa.select(roles.c.id).where(roles.c.code == role_code)).first()
            if role is None:
                continue
            exists = bind.execute(
                sa.select(role_permissions.c.id).where(
                    role_permissions.c.role_id == role[0], role_permissions.c.permission_id == ids[code]
                )
            ).first()
            if exists is None:
                bind.execute(
                    role_permissions.insert().values(
                        id=uuid.uuid4(), role_id=role[0], permission_id=ids[code],
                        created_at=sa.func.now(), updated_at=sa.func.now(),
                    )
                )


def downgrade() -> None:
    bind = op.get_bind()
    permissions, _, role_permissions = _tables()
    codes = [code for code, _ in _PERMISSIONS]
    ids = [row[0] for row in bind.execute(sa.select(permissions.c.id).where(permissions.c.code.in_(codes))).all()]
    if ids:
        bind.execute(role_permissions.delete().where(role_permissions.c.permission_id.in_(ids)))
        bind.execute(permissions.delete().where(permissions.c.id.in_(ids)))
