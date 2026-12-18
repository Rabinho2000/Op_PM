"""Grant narrowly scoped list editing to Project Managers.

Revision ID: b7e9c1d3f5a8
Revises: a6d8f0b2c4e6
"""
from __future__ import annotations

import uuid

import app.db
import sqlalchemy as sa
from alembic import op

revision = "b7e9c1d3f5a8"
down_revision = "a6d8f0b2c4e6"
branch_labels = None
depends_on = None

_PROVISIONING_TABLE = "pm_list_global_write_permission_provisioning"
_ROLE = "project_manager"
_PERMISSIONS = (
    (
        "project.list_checkpoints_edit_all",
        "Editar as caixas de etapas-chave da lista em qualquer projeto (Project Manager)",
    ),
    (
        "project.list_provisional_certificate_edit_all",
        "Editar a data do certificado provisório na lista em qualquer projeto (Project Manager)",
    ),
    (
        "project.installer_edit_all_pm",
        "Definir o instalador na lista em qualquer projeto (Project Manager)",
    ),
    (
        "payment.edit_all_pm",
        "Ver e alterar marcos de pagamento em qualquer projeto (Project Manager)",
    ),
)


def _tables():
    permissions = sa.table(
        "permissions",
        sa.column("id", app.db.GUID()),
        sa.column("code", sa.String(length=128)),
        sa.column("description", sa.String(length=512)),
    )
    roles = sa.table("roles", sa.column("id", app.db.GUID()), sa.column("code", sa.String(length=64)))
    role_permissions = sa.table(
        "role_permissions",
        sa.column("id", app.db.GUID()),
        sa.column("role_id", app.db.GUID()),
        sa.column("permission_id", app.db.GUID()),
    )
    provisioning = sa.table(
        _PROVISIONING_TABLE,
        sa.column("id", app.db.GUID()),
        sa.column("kind", sa.String(length=32)),
        sa.column("owned_row_id", app.db.GUID()),
        sa.column("permission_id", app.db.GUID()),
        sa.column("role_id", app.db.GUID()),
    )
    return permissions, roles, role_permissions, provisioning


def upgrade() -> None:
    bind = op.get_bind()
    permissions, roles, role_permissions, provisioning = _tables()

    existing_ids: dict[str, uuid.UUID | None] = {}
    for code, _description in _PERMISSIONS:
        matches = bind.execute(sa.select(permissions.c.id).where(permissions.c.code == code)).scalars().all()
        if len(matches) > 1:
            raise RuntimeError(f"Multiple permission rows exist for {code!r}; refusing migration.")
        permission_id = matches[0] if matches else None
        existing_ids[code] = permission_id
        if permission_id is not None:
            assigned_roles = bind.execute(
                sa.select(roles.c.code)
                .select_from(role_permissions.outerjoin(roles, role_permissions.c.role_id == roles.c.id))
                .where(role_permissions.c.permission_id == permission_id)
            ).scalars().all()
            unexpected = sorted({role_code or "<unknown role>" for role_code in assigned_roles if role_code != _ROLE})
            if unexpected:
                raise RuntimeError(
                    f"Unexpected role grants for {code!r}: {', '.join(unexpected)}; refusing migration."
                )
            matching_grants = bind.execute(
                sa.select(role_permissions.c.id)
                .join(roles, roles.c.id == role_permissions.c.role_id)
                .where(role_permissions.c.permission_id == permission_id, roles.c.code == _ROLE)
            ).scalars().all()
            if len(matching_grants) > 1:
                raise RuntimeError(f"Duplicate grant for {code!r} and {_ROLE!r}; refusing migration.")

    if not sa.inspect(bind).has_table(_PROVISIONING_TABLE):
        op.create_table(
            _PROVISIONING_TABLE,
            sa.Column("id", app.db.GUID(), nullable=False),
            sa.Column("kind", sa.String(length=32), nullable=False),
            sa.Column("owned_row_id", app.db.GUID(), nullable=False),
            sa.Column("permission_id", app.db.GUID(), nullable=False),
            sa.Column("role_id", app.db.GUID(), nullable=True),
            sa.PrimaryKeyConstraint("id"),
        )

    role_id = bind.execute(sa.select(roles.c.id).where(roles.c.code == _ROLE)).scalar_one_or_none()
    for code, description in _PERMISSIONS:
        permission_id = existing_ids[code]
        if permission_id is None:
            permission_id = uuid.uuid4()
            bind.execute(permissions.insert().values(id=permission_id, code=code, description=description))
            bind.execute(
                provisioning.insert().values(
                    id=uuid.uuid4(),
                    kind="permission",
                    owned_row_id=permission_id,
                    permission_id=permission_id,
                    role_id=None,
                )
            )
        if role_id is None:
            continue
        existing_grant = bind.execute(
            sa.select(role_permissions.c.id).where(
                role_permissions.c.role_id == role_id,
                role_permissions.c.permission_id == permission_id,
            )
        ).scalar_one_or_none()
        if existing_grant is None:
            grant_id = uuid.uuid4()
            bind.execute(
                role_permissions.insert().values(id=grant_id, role_id=role_id, permission_id=permission_id)
            )
            bind.execute(
                provisioning.insert().values(
                    id=uuid.uuid4(),
                    kind="role_permission",
                    owned_row_id=grant_id,
                    permission_id=permission_id,
                    role_id=role_id,
                )
            )


def downgrade() -> None:
    bind = op.get_bind()
    if not sa.inspect(bind).has_table(_PROVISIONING_TABLE):
        return
    permissions, _roles, role_permissions, provisioning = _tables()
    created_permissions: set[uuid.UUID] = set()
    for kind, row_id, permission_id in bind.execute(
        sa.select(provisioning.c.kind, provisioning.c.owned_row_id, provisioning.c.permission_id)
    ).all():
        if kind == "role_permission":
            bind.execute(role_permissions.delete().where(role_permissions.c.id == row_id))
        elif kind == "permission":
            created_permissions.add(permission_id)
    for permission_id in created_permissions:
        used = bind.execute(
            sa.select(role_permissions.c.id).where(role_permissions.c.permission_id == permission_id).limit(1)
        ).first()
        if used is None:
            bind.execute(permissions.delete().where(permissions.c.id == permission_id))
    op.drop_table(_PROVISIONING_TABLE)
