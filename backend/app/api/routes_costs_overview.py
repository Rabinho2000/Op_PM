"""API da página Custos (todas as obras visíveis)."""
from __future__ import annotations

import datetime as dt

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from app.db import get_db
from app.schemas.costs_overview import CostsOverviewRead
from app.security.current_user import get_auth_context
from app.security.guards import permission_denied_message
from app.security.permissions import AuthContext
from app.services.costs_overview import get_costs_overview

router = APIRouter(prefix="/api/costs", tags=["costs"])


@router.get(
    "/overview",
    response_model=CostsOverviewRead,
    dependencies=[Depends(permission_denied_message("Sem permissão para ver os custos das obras."))],
)
def get_costs_overview_endpoint(
    date_from: dt.date | None = Query(default=None),
    date_to: dt.date | None = Query(default=None),
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
) -> CostsOverviewRead:
    if date_from and date_to and date_from > date_to:
        raise HTTPException(status_code=422, detail="A data inicial é posterior à data final.")
    return get_costs_overview(db, ctx=ctx, date_from=date_from, date_to=date_to)
