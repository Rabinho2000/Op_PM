from __future__ import annotations

import importlib.util
import os
import subprocess
import sys
import uuid
from pathlib import Path

import app.db
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

from app.security.catalog import ROLE_PM, ROLES

BACKEND_DIR = Path(__file__).resolve().parents[1]
PREVIOUS_HEAD = "a6d8f0b2c4e6"
THIS_REVISION = "b7e9c1d3f5a8"
PERMISSIONS = {
    "project.list_checkpoints_edit_all",
    "project.list_provisional_certificate_edit_all",
    "project.installer_edit_all_pm",
    "payment.edit_all_pm",
}
PROVISIONING_TABLE = "pm_list_global_write_permission_provisioning"
MIGRATION_PATH = BACKEND_DIR / "alembic" / "versions" / "b7e9c1d3f5a8_pm_lista_global_writes.py"


def _run_alembic(database_path: Path, *arguments: str) -> subprocess.CompletedProcess[str]:
    environment = os.environ.copy()
    environment.pop("PYTHONPATH", None)
    environment.update(
        {
            "APP_ENV": "test",
            "AUTH_ENABLED": "false",
            "DATABASE_URL": f"sqlite:///{database_path}",
            "EXPECTED_DB_DIALECT": "sqlite",
        }
    )
    return subprocess.run(
        [sys.executable, "-m", "alembic", *arguments],
        cwd=BACKEND_DIR,
        env=environment,
        capture_output=True,
        text=True,
        check=False,
        timeout=300,
    )


def _alembic_ok(database_path: Path, *arguments: str) -> None:
    result = _run_alembic(database_path, *arguments)
    assert result.returncode == 0, result.stdout + result.stderr


def _seed_roles(engine: sa.Engine) -> dict[str, uuid.UUID]:
    roles = sa.table(
        "roles",
        sa.column("id", app.db.GUID()),
        sa.column("code", sa.String()),
        sa.column("name", sa.String()),
        sa.column("description", sa.String()),
    )
    with engine.begin() as connection:
        role_ids: dict[str, uuid.UUID] = {}
        for code, name in ROLES.items():
            role_id = connection.execute(sa.select(roles.c.id).where(roles.c.code == code)).scalar_one_or_none()
            if role_id is None:
                role_id = uuid.uuid4()
                connection.execute(roles.insert().values(id=role_id, code=code, name=name, description=""))
            role_ids[code] = role_id
        return role_ids


def _invoke_upgrade(engine: sa.Engine) -> None:
    spec = importlib.util.spec_from_file_location("pm_list_global_write_migration", MIGRATION_PATH)
    assert spec is not None and spec.loader is not None
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    with engine.begin() as connection:
        with Operations.context(MigrationContext.configure(connection)):
            migration.upgrade()


def test_catalog_grants_new_permissions_only_to_project_managers():
    from app.security.catalog import PERMISSIONS as CATALOG_PERMISSIONS, ROLE_PERMISSIONS

    assert PERMISSIONS <= CATALOG_PERMISSIONS.keys()
    for code in PERMISSIONS:
        grants = {role for role, codes in ROLE_PERMISSIONS.items() if code in codes}
        assert grants == {ROLE_PM}


def test_migration_upgrade_repeat_and_downgrade(tmp_path: Path):
    database_path = tmp_path / "pm-list-global-permissions.db"
    _alembic_ok(database_path, "upgrade", PREVIOUS_HEAD)
    engine = sa.create_engine(f"sqlite:///{database_path}")
    try:
        role_ids = _seed_roles(engine)
        _invoke_upgrade(engine)
        _alembic_ok(database_path, "upgrade", THIS_REVISION)
        with engine.connect() as connection:
            grant_rows = connection.execute(
                sa.text(
                    "SELECT r.code, p.code FROM role_permissions rp "
                    "JOIN roles r ON r.id=rp.role_id JOIN permissions p ON p.id=rp.permission_id "
                    "WHERE p.code IN :codes"
                ).bindparams(sa.bindparam("codes", expanding=True)),
                {"codes": sorted(PERMISSIONS)},
            ).all()
            assert {permission for _role, permission in grant_rows} == PERMISSIONS
            assert {role for role, _permission in grant_rows} == {ROLE_PM}
            assert connection.execute(
                sa.text("SELECT COUNT(*) FROM role_permissions WHERE role_id=:role_id").bindparams(
                    sa.bindparam("role_id", type_=app.db.GUID())
                ),
                {"role_id": role_ids[ROLE_PM]},
            ).scalar_one() == len(PERMISSIONS)
            assert sa.inspect(connection).has_table(PROVISIONING_TABLE)

        # A second upgrade is a no-op and does not create duplicate grants.
        _alembic_ok(database_path, "upgrade", THIS_REVISION)
        with engine.connect() as connection:
            assert connection.execute(
                sa.text("SELECT COUNT(*) FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id "
                        "WHERE p.code IN :codes").bindparams(sa.bindparam("codes", expanding=True)),
                {"codes": sorted(PERMISSIONS)},
            ).scalar_one() == len(PERMISSIONS)

        _alembic_ok(database_path, "downgrade", PREVIOUS_HEAD)
        with engine.connect() as connection:
            assert connection.execute(
                sa.text("SELECT COUNT(*) FROM permissions WHERE code IN :codes").bindparams(
                    sa.bindparam("codes", expanding=True)
                ),
                {"codes": sorted(PERMISSIONS)},
            ).scalar_one() == 0
            assert not sa.inspect(connection).has_table(PROVISIONING_TABLE)
    finally:
        engine.dispose()
