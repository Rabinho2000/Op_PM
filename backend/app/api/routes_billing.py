"""Faturação: marcos que já podem ser faturados e previsão pelo calendário de obras."""
from __future__ import annotations

import datetime as dt
import uuid
from decimal import Decimal

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.db import get_db
from app.security.current_user import get_auth_context
from app.security.guards import permission_denied_message
from app.security.permissions import AuthContext
from app.services.billing import (
    billing_forecast,
    milestone_split,
    notify_due_billing,
    require_billing_forecast_access,
)
from app.config import get_settings

router = APIRouter(prefix="/api/billing", tags=["billing"])


class BillingForecastItem(BaseModel):
    project_id: uuid.UUID
    project_name: str
    client_name: str | None
    pm_name: str | None
    lifecycle_status: str | None
    lifecycle_label: str | None
    milestone: str
    milestone_label: str
    state: str
    date: dt.date | None
    date_source: str | None
    amount: Decimal | None


class BillingForecastRead(BaseModel):
    items: list[BillingForecastItem]
    # % geral por marco (para obras sem % do contrato; vazio: sem valores).
    split: dict[str, Decimal]
    # Há valores (alguma obra com % e preço de venda, ou % geral definida).
    has_amounts: bool
    certificate_lag_days: int


@router.get(
    "/forecast",
    response_model=BillingForecastRead,
    dependencies=[Depends(permission_denied_message("Sem permissão para ver a faturação."))],
)
def billing_forecast_endpoint(
    db: Session = Depends(get_db), ctx: AuthContext = Depends(get_auth_context)
) -> BillingForecastRead:
    require_billing_forecast_access(ctx)
    # Marcos que ficaram faturáveis só com o tempo (30 dias após entrega).
    notify_due_billing(db)
    items = billing_forecast(db, ctx=ctx)
    return BillingForecastRead(
        items=[BillingForecastItem(**vars(item)) for item in items],
        split=milestone_split(),
        has_amounts=any(item.amount is not None for item in items),
        certificate_lag_days=get_settings().billing_certificate_lag_days,
    )
