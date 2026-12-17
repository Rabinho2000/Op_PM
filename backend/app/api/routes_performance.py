"""Endpoints da página única "Metas e indicadores" — ver
app/services/performance.py e docs/PERFORMANCE_METRICS.md.
"""
from __future__ import annotations

import datetime as dt
import uuid

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from app.db import get_db
from app.models.people import Person
from app.models.performance import GoalPeriod
from app.schemas.performance import (
    CumulativeBuiltPoint,
    CumulativeBuiltRead,
    GoalPeriodCreate,
    GoalPeriodRead,
    GoalPeriodUpdate,
    PerformanceSummary,
    PortfolioBreakdownRead,
    YearlyIndicator,
    CompletedTaskRead,
    CompletedTasksWeeklyPmRead,
    CompletedTasksWeeklyRead,
)
from app.security.permissions import AuthContext
from app.services.performance import (
    cumulative_built_by_day,
    completed_without_date,
    PerformanceError,
    completed_tasks_by_week,
    compute_goal_progress,
    compute_portfolio_breakdown,
    create_goal,
    installations_and_kwp_by_year,
    list_goals,
    update_goal,
)
from app.security.guards import require_permission
from app.security.perm import Perm

router = APIRouter(prefix="/api/performance", tags=["performance"])


require_performance_view = require_permission(
    Perm.PERFORMANCE_VIEW_ALL, Perm.PERFORMANCE_VIEW_OWN, detail="Sem permissão para ver metas e indicadores."
)


@router.get("/completed-tasks-weekly", response_model=list[CompletedTasksWeeklyRead])
def completed_tasks_weekly_endpoint(
    from_date: dt.date | None = Query(default=None, alias="from"),
    to_date: dt.date | None = Query(default=None, alias="to"),
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(require_performance_view),
) -> list[CompletedTasksWeeklyRead]:
    try:
        weeks = completed_tasks_by_week(db, ctx, from_date=from_date, to_date=to_date)
    except PerformanceError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return [
        CompletedTasksWeeklyRead(
            iso_year=week.iso_year,
            iso_week=week.iso_week,
            week_start=week.week_start,
            week_end=week.week_end,
            pms=[
                CompletedTasksWeeklyPmRead(
                    pm_person_id=pm.pm_person_id,
                    pm_display_name=pm.pm_display_name,
                    task_count=len(pm.tasks),
                    subtask_count=pm.subtask_count,
                    tasks=[
                        CompletedTaskRead(
                            id=task.id,
                            title=task.title,
                            project_id=task.project_id,
                            project_name=task.project_name,
                            completed_at=task.completed_at,
                        )
                        for task in pm.tasks
                    ],
                )
                for pm in week.pms
            ],
        )
        for week in weeks
    ]


def _goal_to_read(db: Session, goal: GoalPeriod) -> GoalPeriodRead:
    progress = compute_goal_progress(db, goal)
    data = GoalPeriodRead.model_validate(goal)
    if goal.pm_person_id:
        person = db.get(Person, goal.pm_person_id)
        data.pm_display_name = person.display_name if person else None
    data.realized = progress.realized
    data.percent = progress.percent
    data.missing = progress.missing
    data.expected_pace = progress.expected_pace
    data.projection = progress.projection
    data.pace_status = progress.pace_status
    return data


@router.get("/kwp-cumulative", response_model=CumulativeBuiltRead)
def kwp_cumulative_endpoint(
    year: int | None = Query(default=None, ge=2000, le=2100),
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(require_performance_view),
) -> CumulativeBuiltRead:
    """kWp construído acumulado no ano, dia a dia, e a meta anual de kWp."""
    effective_year = year or dt.date.today().year
    points = cumulative_built_by_day(db, year=effective_year)
    def yearly_goal(metrics: tuple[str, ...]) -> GoalPeriod | None:
        return (
            db.query(GoalPeriod)
            .filter(
                GoalPeriod.period_type == "year",
                GoalPeriod.year == effective_year,
                GoalPeriod.scope == "company",
                GoalPeriod.metric.in_(metrics),
            )
            .first()
        )

    kwp_goal = yearly_goal(("kwp", "power_installed"))
    installations_goal = yearly_goal(("installations", "projects_completed"))
    return CumulativeBuiltRead(
        year=effective_year,
        points=[CumulativeBuiltPoint(**p.__dict__) for p in points],
        target_kwp=kwp_goal.target_value if kwp_goal else None,
        target_installations=installations_goal.target_value if installations_goal else None,
    )


@router.get("/summary", response_model=PerformanceSummary)
def performance_summary_endpoint(
    year: int | None = Query(default=None),
    pm_person_id: uuid.UUID | None = Query(default=None),
    period_type: str | None = Query(default=None, description="year | quarter | semester | month"),
    quarter: int | None = Query(default=None),
    semester: int | None = Query(default=None),
    month: int | None = Query(default=None),
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(require_performance_view),
) -> PerformanceSummary:
    effective_year = year or dt.date.today().year
    goals = list_goals(
        db,
        ctx,
        year=effective_year,
        pm_person_id=pm_person_id,
        period_type=period_type,
        quarter=quarter,
        semester=semester,
        month=month,
    )
    portfolio = compute_portfolio_breakdown(db, ctx)
    yearly = installations_and_kwp_by_year(db, ctx)
    without_date_count, without_date_kwp = completed_without_date(db, pm_person_id=pm_person_id)

    return PerformanceSummary(
        goals=[_goal_to_read(db, g) for g in goals],
        portfolio=PortfolioBreakdownRead(
            not_started=portfolio.not_started,
            in_progress=portfolio.in_progress,
            completed=portfolio.completed,
            kwp_not_started=portfolio.kwp_not_started,
            kwp_in_progress=portfolio.kwp_in_progress,
            kwp_completed=portfolio.kwp_completed,
            certified_count=portfolio.certified_count,
            pending_certification_count=portfolio.pending_certification_count,
        ),
        yearly=[YearlyIndicator(year=y, installations=v["installations"], kwp=v["kwp"]) for y, v in yearly.items()],
        completed_without_date=without_date_count,
        completed_without_date_kwp=without_date_kwp,
    )


@router.get("/goals", response_model=list[GoalPeriodRead])
def list_goals_endpoint(
    year: int | None = Query(default=None),
    pm_person_id: uuid.UUID | None = Query(default=None),
    period_type: str | None = Query(default=None, description="year | quarter | semester | month"),
    quarter: int | None = Query(default=None),
    semester: int | None = Query(default=None),
    month: int | None = Query(default=None),
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(require_performance_view),
) -> list[GoalPeriodRead]:
    goals = list_goals(
        db,
        ctx,
        year=year,
        pm_person_id=pm_person_id,
        period_type=period_type,
        quarter=quarter,
        semester=semester,
        month=month,
    )
    return [_goal_to_read(db, g) for g in goals]


@router.post("/goals", response_model=GoalPeriodRead, status_code=201)
def create_goal_endpoint(
    body: GoalPeriodCreate,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(
        require_permission(Perm.PERFORMANCE_MANAGE_GOALS, detail="Sem permissão para criar metas.")
    ),
) -> GoalPeriodRead:
    try:
        goal = create_goal(
            db,
            period_type=body.period_type,
            year=body.year,
            quarter=body.quarter,
            semester=body.semester,
            month=body.month,
            metric=body.metric,
            target_value=body.target_value,
            scope=body.scope,
            pm_person_id=body.pm_person_id,
            created_by_person_id=ctx.person_id,
            notes=body.notes,
        )
    except PerformanceError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return _goal_to_read(db, goal)


@router.patch("/goals/{goal_id}", response_model=GoalPeriodRead)
def update_goal_endpoint(
    goal_id: uuid.UUID,
    body: GoalPeriodUpdate,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(
        require_permission(Perm.PERFORMANCE_MANAGE_GOALS, detail="Sem permissão para editar metas.")
    ),
) -> GoalPeriodRead:
    goal = db.get(GoalPeriod, goal_id)
    if goal is None:
        raise HTTPException(status_code=404, detail="Meta não encontrada.")
    try:
        updated = update_goal(
            db, goal=goal, changes=body.model_dump(exclude_unset=True), changed_by_person_id=ctx.person_id
        )
    except PerformanceError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return _goal_to_read(db, updated)
