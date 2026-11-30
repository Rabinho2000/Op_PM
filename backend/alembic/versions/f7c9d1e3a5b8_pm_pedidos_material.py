"""PMs tratam os pedidos de material do princípio ao fim.

Dá ao papel Project Manager `material_request.approve` (enviar, registar
orçamento, aprovar) e `material_request.adjudicate`. Decisão de negócio de
28/11/2026. Cada passo continua registado no histórico do pedido.

Revision ID: f7c9d1e3a5b8
Revises: e6b8c0d2f4a7
"""
from __future__ import annotations

import uuid
from collections.abc import Sequence

import app.db
import sqlalchemy as sa
from alembic import op

revision: str = "f7c9d1e3a5b8"
down_revision: str | Sequence[str] | None = "e6b8c0d2f4a7"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ROLE = "project_manager"
_PERMISSIONS = ("material_request.approve", "material_request.adjudicate")


def _tables():
    permissions = sa.table("permissions", sa.column("id", app.db.GUID()), sa.column("code", sa.String(128)))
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


def _ids(bind):
    permissions, roles, _ = _tables()
    role = bind.execute(sa.select(roles.c.id).where(roles.c.code == _ROLE)).first()
    perm_ids = [row[0] for row in bind.execute(sa.select(permissions.c.id).where(permissions.c.code.in_(_PERMISSIONS))).all()]
    return (role[0] if role else None), perm_ids


def upgrade() -> None:
    bind = op.get_bind()
    _, _, role_permissions = _tables()
    role_id, perm_ids = _ids(bind)
    if role_id is None:
        return
    for permission_id in perm_ids:
        exists = bind.execute(
            sa.select(role_permissions.c.id).where(
                role_permissions.c.role_id == role_id, role_permissions.c.permission_id == permission_id
            )
        ).first()
        if exists is None:
            bind.execute(
                role_permissions.insert().values(
                    id=uuid.uuid4(), role_id=role_id, permission_id=permission_id,
                    created_at=sa.func.now(), updated_at=sa.func.now(),
                )
            )


def downgrade() -> None:
    bind = op.get_bind()
    _, _, role_permissions = _tables()
    role_id, perm_ids = _ids(bind)
    if role_id is None or not perm_ids:
        return
    bind.execute(
        role_permissions.delete().where(
            role_permissions.c.role_id == role_id, role_permissions.c.permission_id.in_(perm_ids)
        )
    )
