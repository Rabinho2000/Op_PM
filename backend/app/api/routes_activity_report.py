"""Relatório semanal/mensal de projetos, tarefas e atividade dos PMs.

`reports.view_all` (Chefe de Operações, Administrador) vê todos os PMs ou um
à escolha; `reports.view_own` (PM) vê só o seu.
"""
from __future__ import annotations

import datetime as dt
import uuid
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from app.config import Settings, get_settings
from app.db import get_db
from app.security.current_user import get_auth_context
from app.security.perm import Perm
from app.security.permissions import AuthContext
from app.services.activity_report import LISBON, build_report, period_for, report_people

router = APIRouter(prefix="/api/reports", tags=["reports"])


@router.get("/activity")
def activity_report_endpoint(
    period: Literal["week", "month"] = Query(default="week"),
    date: dt.date | None = Query(default=None, description="Um dia dentro do período; por omissão, hoje."),
    person_id: uuid.UUID | None = Query(default=None),
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(get_auth_context),
    settings: Settings = Depends(get_settings),
) -> dict:
    view_all = ctx.has_permission(Perm.REPORTS_VIEW_ALL)
    if not view_all and not ctx.has_permission(Perm.REPORTS_VIEW_OWN):
        raise HTTPException(status_code=403, detail="Sem permissão para ver relatórios.")
    if view_all:
        available = report_people(db)
        if person_id is not None:
            people = [person_id]
        else:
            people = [p.id for p in available]
    else:
        if person_id is not None and person_id != ctx.person_id:
            raise HTTPException(status_code=403, detail="Só pode ver o seu próprio relatório.")
        available = []
        people = [ctx.person_id] if ctx.person_id else []
    reference = date or dt.datetime.now(LISBON).date()
    report = build_report(db, settings, period_for(period, reference), people)
    report["can_view_all"] = view_all
    report["available_people"] = [{"person_id": str(p.id), "name": p.display_name} for p in available]
    return report
