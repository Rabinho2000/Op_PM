"""Quem vê os custos das obras: Administrador, Chefe de Operações, PM e Financeiro."""
from __future__ import annotations

import importlib.util
import uuid
from pathlib import Path

import app.db
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

from app.security.catalog import ROLE_PERMISSIONS

MIGRATION_PATH = Path(__file__).resolve().parents[1] / "alembic" / "versions" / "a4d6f8b0c2e5_custos_sem_comercial.py"


def test_catalog_cost_view_roles():
    with_cost_view = {role for role, perms in ROLE_PERMISSIONS.items() if "cost.view" in perms}
    assert with_cost_view == {"administrador", "chefe_operacoes", "project_manager", "financeiro"}


def _migration():
    spec = importlib.util.spec_from_file_location("custos_sem_comercial", MIGRATION_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _run(engine: sa.Engine, step: str) -> None:
    with engine.begin() as connection, Operations.context(MigrationContext.configure(connection)):
        getattr(_migration(), step)()


def _grants(engine: sa.Engine) -> set[str]:
    with engine.connect() as connection:
        return set(
            connection.execute(
                sa.text(
                    "SELECT r.code FROM role_permissions rp JOIN roles r ON r.id = rp.role_id "
                    "JOIN permissions p ON p.id = rp.permission_id WHERE p.code = 'cost.view'"
                )
            ).scalars()
        )


def test_migration_revokes_only_comercial_and_downgrade_restores(tmp_path: Path):
    engine = sa.create_engine(f"sqlite:///{tmp_path / 'perm.db'}")
    metadata = sa.MetaData()
    guid = app.db.GUID()
    permissions = sa.Table("permissions", metadata, sa.Column("id", guid, primary_key=True), sa.Column("code", sa.String(128)))
    roles = sa.Table("roles", metadata, sa.Column("id", guid, primary_key=True), sa.Column("code", sa.String(64)))
    role_permissions = sa.Table(
        "role_permissions",
        metadata,
        sa.Column("id", guid, primary_key=True),
        sa.Column("role_id", guid),
        sa.Column("permission_id", guid),
    )
    metadata.create_all(engine)
    perm_id = uuid.uuid4()
    other_perm = uuid.uuid4()
    role_ids = {code: uuid.uuid4() for code in ("administrador", "project_manager", "financeiro", "comercial")}
    with engine.begin() as connection:
        connection.execute(permissions.insert(), [{"id": perm_id, "code": "cost.view"}, {"id": other_perm, "code": "project.view_all"}])
        connection.execute(roles.insert(), [{"id": rid, "code": code} for code, rid in role_ids.items()])
        connection.execute(
            role_permissions.insert(),
            [{"id": uuid.uuid4(), "role_id": rid, "permission_id": perm_id} for rid in role_ids.values()]
            + [{"id": uuid.uuid4(), "role_id": role_ids["comercial"], "permission_id": other_perm}],
        )

    _run(engine, "upgrade")
    assert _grants(engine) == {"administrador", "project_manager", "financeiro"}
    _run(engine, "upgrade")  # idempotente
    assert _grants(engine) == {"administrador", "project_manager", "financeiro"}
    with engine.connect() as connection:
        # As outras permissões do Comercial ficam.
        assert connection.execute(
            sa.select(sa.func.count()).select_from(role_permissions).where(role_permissions.c.permission_id == other_perm)
        ).scalar_one() == 1

    _run(engine, "downgrade")
    assert _grants(engine) == {"administrador", "project_manager", "financeiro", "comercial"}
