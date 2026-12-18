"""Upgrade/downgrade coverage for inventory category parent links."""
from __future__ import annotations

import os
import sqlite3
import subprocess
import sys
from pathlib import Path

BASE_REVISION = "b7e9c1d3f5a8"
THIS_REVISION = "c8d2f4a6b0e1"
BACKEND_DIR = Path(__file__).resolve().parents[1]


def _alembic(database_path: Path, *arguments: str) -> None:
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
    result = subprocess.run(
        [sys.executable, "-m", "alembic", *arguments],
        cwd=BACKEND_DIR,
        env=environment,
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stdout + result.stderr


def test_inventory_category_hierarchy_migration_round_trips(tmp_path):
    database = tmp_path / "category-hierarchy.db"
    _alembic(database, "upgrade", BASE_REVISION)
    with sqlite3.connect(database) as connection:
        before = connection.execute("SELECT COUNT(*) FROM inventory_categories").fetchone()[0]
        assert "parent_name" not in {
            row[1] for row in connection.execute("PRAGMA table_info(inventory_categories)")
        }

    _alembic(database, "upgrade", THIS_REVISION)
    with sqlite3.connect(database) as connection:
        columns = {row[1] for row in connection.execute("PRAGMA table_info(inventory_categories)")}
        assert "parent_name" in columns
        assert connection.execute("SELECT COUNT(*) FROM inventory_categories").fetchone()[0] == before
        assert connection.execute("SELECT COUNT(*) FROM inventory_categories WHERE parent_name IS NOT NULL").fetchone()[0] == 0
        foreign_keys = connection.execute("PRAGMA foreign_key_list(inventory_categories)").fetchall()
        parent_fk = next(row for row in foreign_keys if row[3] == "parent_name")
        assert parent_fk[2:5] == ("inventory_categories", "parent_name", "name")
        assert parent_fk[6] == "RESTRICT"

    _alembic(database, "downgrade", BASE_REVISION)
    with sqlite3.connect(database) as connection:
        assert "parent_name" not in {
            row[1] for row in connection.execute("PRAGMA table_info(inventory_categories)")
        }
        assert connection.execute("SELECT COUNT(*) FROM inventory_categories").fetchone()[0] == before

    _alembic(database, "upgrade", THIS_REVISION)
