"""Migração b8d2f4a6c0e3: fatura emitida por marco de pagamento."""
from __future__ import annotations

import os
import sqlite3
import subprocess
import sys
import uuid
from pathlib import Path

PREVIOUS_HEAD = "e4c7a9b1d3f5"
THIS_REVISION = "b8d2f4a6c0e3"
BACKEND_DIR = Path(__file__).resolve().parents[1]


def _alembic_ok(database_path: Path, *arguments: str) -> None:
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


def _columns(connection: sqlite3.Connection) -> set[str]:
    return {row[1] for row in connection.execute("PRAGMA table_info(project_payment_milestones)")}


def test_received_rows_become_invoiced_and_downgrade_removes_columns(tmp_path):
    database = tmp_path / "invoiced.db"
    _alembic_ok(database, "upgrade", PREVIOUS_HEAD)

    person_id = str(uuid.uuid4())
    with sqlite3.connect(database) as connection:
        # Sem PRAGMA foreign_keys: as FK não são verificadas, basta a linha do marco.
        connection.executemany(
            "INSERT INTO project_payment_milestones (id, project_id, milestone, received, marked_at, marked_by_person_id)"
            " VALUES (?, ?, ?, ?, ?, ?)",
            [
                (str(uuid.uuid4()), str(uuid.uuid4()), "adjudicacao", 1, "2026-11-20 10:00:00", person_id),
                (str(uuid.uuid4()), str(uuid.uuid4()), "fim_obra", 0, None, None),
            ],
        )

    _alembic_ok(database, "upgrade", THIS_REVISION)
    with sqlite3.connect(database) as connection:
        rows = dict(
            (milestone, (invoiced, invoiced_at, invoiced_by))
            for milestone, invoiced, invoiced_at, invoiced_by in connection.execute(
                "SELECT milestone, invoiced, invoiced_at, invoiced_by_person_id FROM project_payment_milestones"
            )
        )
    assert rows["adjudicacao"] == (1, "2026-11-20 10:00:00", person_id)
    assert rows["fim_obra"] == (0, None, None)

    _alembic_ok(database, "downgrade", PREVIOUS_HEAD)
    with sqlite3.connect(database) as connection:
        assert {"invoiced", "invoiced_at", "invoiced_by_person_id"}.isdisjoint(_columns(connection))
        assert connection.execute("SELECT count(*) FROM project_payment_milestones").fetchone() == (2,)
