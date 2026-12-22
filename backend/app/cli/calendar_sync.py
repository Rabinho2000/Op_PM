"""Repete a sincronização com o Outlook das marcações pendentes ou com erro.

Uso: python -m app.cli.calendar_sync
(útil depois de configurar o Graph ou após uma falha temporária).
"""
from __future__ import annotations

from app.config import get_settings
from app.db import SessionLocal
from app.services import calendar_sync


def main() -> int:
    settings = get_settings()
    if not settings.calendar_sync_active():
        print("Sincronização com o Outlook desligada (GRAPH_ENABLED / GRAPH_CALENDAR_SYNC_ENABLED / GRAPH_PLANNING_MAILBOX).")
        return 1
    db = SessionLocal()
    try:
        ids = calendar_sync.pending_event_ids(db)
        synced = calendar_sync.sync_events(db, ids, settings)
        print(f"{synced} de {len(ids)} marcações sincronizadas.")
        return 0 if synced == len(ids) else 2
    finally:
        db.close()


if __name__ == "__main__":
    raise SystemExit(main())
