"""Notifica o Financeiro dos marcos que ficam faturáveis só com o tempo
(«30 dias após entrega»). Idempotente: pode correr todos os dias (timer).

A app também faz esta verificação quando alguém com faturação abre o sino ou a
página Faturação (no máximo uma vez por hora); o comando garante a notificação
mesmo que ninguém abra a app.

Utilização:
    python -m app.cli.billing_notify
"""
from __future__ import annotations

from app.db import SessionLocal
from app.services.billing import notify_due_billing


def main() -> int:
    db = SessionLocal()
    try:
        created = notify_due_billing(db)
    finally:
        db.close()
    print(f"Notificações de faturação criadas: {created}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
