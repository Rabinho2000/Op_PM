import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  CalendarEvent,
  DashboardSummary,
  DashboardWorkProject,
  DashboardWorks,
  GoalChartData,
  GoalPeriod,
  getDashboardSummary,
  getDashboardWorks,
  getPerformanceSummary,
  Holiday,
  listCalendarEvents,
  listHolidays,
  PerformanceSummary,
  previewGoalChart,
  errorMessage,
} from "../api/client";
import Icon from "../components/Icon";
import { useLifecycleStatuses } from "../components/LifecycleStatus";
import { Alert, Badge, Card, EmptyState, ErrorState, LoadingState, PageHeader, StatCard } from "../components/ui";
import { useSession } from "../session/SessionContext";
import { addDaysIso, formatDatePt, lisbonWallClockToIso, todayIsoLisbon } from "../utils/dates";
import "./Home.css";
import EntityTag from "../components/EntityTag";

// Painel inicial — visão geral da operação:
//  1. kWp e instalações construídas no ano, face à meta anual (Metas e indicadores);
//  2. obras a decorrer e obras a começar nas próximas 2 semanas;
//  3. projetos do ano por estado;
//  4. deslocações/tarefas da semana (calendário de planeamento).
// Todos os números vêm do servidor; aqui só se apresenta.

const UPCOMING_DAYS = 14;
const WORK_LIST_LIMIT = 8;

function greeting(now: Date = new Date()): string {
  const hour = Number(
    new Intl.DateTimeFormat("pt-PT", { timeZone: "Europe/Lisbon", hour: "2-digit", hour12: false }).format(now)
  );
  if (hour < 13) return "Bom dia";
  if (hour < 20) return "Boa tarde";
  return "Boa noite";
}

function mondayOf(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  const weekday = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
  return addDaysIso(iso, -weekday);
}

function toNumber(value: string | number | null | undefined): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function formatNumber(value: number, decimals = 0): string {
  return value.toLocaleString("pt-PT", { minimumFractionDigits: 0, maximumFractionDigits: decimals });
}

// --- 1. KPIs anuais ---------------------------------------------------------

const PACE_LABELS: Record<GoalPeriod["pace_status"], { label: string; tone: "success" | "warning" | "neutral" }> = {
  ahead: { label: "Acima do ritmo", tone: "success" },
  on_track: { label: "No ritmo", tone: "success" },
  behind: { label: "Abaixo do ritmo", tone: "warning" },
  no_target: { label: "Sem meta", tone: "neutral" },
};

function pickYearGoal(goals: GoalPeriod[], metrics: string[]): GoalPeriod | null {
  const yearly = goals.filter((goal) => goal.period_type === "year" && metrics.includes(goal.metric));
  return yearly.find((goal) => goal.scope === "company") ?? yearly[0] ?? null;
}

function KpiCard({
  title,
  unit,
  decimals,
  realized,
  goal,
  canManageGoals,
}: {
  title: string;
  unit: string;
  decimals: number;
  realized: number;
  goal: GoalPeriod | null;
  canManageGoals: boolean;
}) {
  const target = goal ? toNumber(goal.target_value) : 0;
  const percent = target > 0 ? (realized / target) * 100 : 0;
  const expected = goal ? toNumber(goal.expected_pace) : 0;
  const expectedPercent = target > 0 ? Math.min(100, (expected / target) * 100) : 0;
  const pace = goal ? PACE_LABELS[goal.pace_status] : null;
  return (
    <section className="card home-kpi" aria-label={title}>
      <div className="home-kpi__title">{title}</div>
      <div className="home-kpi__value">
        <span data-testid={`kpi-${unit}`}>{formatNumber(realized, decimals)}</span>
        {goal && <span className="home-kpi__target"> / {formatNumber(target, decimals)} {unit}</span>}
        {!goal && <span className="home-kpi__target"> {unit}</span>}
      </div>
      {goal ? (
        <>
          <div
            className="home-kpi__bar"
            role="progressbar"
            aria-valuenow={Math.round(percent)}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={`${title}: ${Math.round(percent)}% da meta anual`}
          >
            <span className="home-kpi__bar-fill" style={{ width: `${Math.min(100, percent)}%` }} />
            <span className="home-kpi__bar-pace" style={{ left: `${expectedPercent}%` }} title={`Ritmo esperado hoje: ${formatNumber(expected, decimals)} ${unit}`} />
          </div>
          <div className="home-kpi__meta">
            <strong>{formatNumber(percent, 0)}%</strong> da meta anual
            {pace && <Badge tone={pace.tone}>{pace.label}</Badge>}
          </div>
          <div className="home-kpi__meta muted small">
            Esperado hoje: {formatNumber(expected, decimals)} · Projeção no fim do ano: {formatNumber(toNumber(goal.projection), decimals)}
          </div>
        </>
      ) : (
        <div className="home-kpi__meta muted small">
          Sem meta anual definida.{" "}
          {canManageGoals && <Link to="/performance">Definir em Metas e indicadores</Link>}
        </div>
      )}
    </section>
  );
}

// --- 3. Projetos do ano por estado -------------------------------------------

function StatusBreakdown({ year, data, error }: { year: number; data: GoalChartData | null; error: string | null }) {
  const statuses = useLifecycleStatuses();
  const ordered = useMemo(() => {
    if (!data) return [];
    const order = new Map(statuses.map((status, index) => [status.code, index]));
    return [...data.points].sort((a, b) => (order.get(a.key) ?? 99) - (order.get(b.key) ?? 99) || a.label.localeCompare(b.label, "pt-PT"));
  }, [data, statuses]);
  const total = ordered.reduce((sum, point) => sum + point.count, 0);

  return (
    <section className="card home-status" aria-label={`Projetos de ${year} por estado`}>
      <div className="home-kpi__title">Projetos de {year} por estado</div>
      {error ? (
        <Alert tone="danger">{error}</Alert>
      ) : !data ? (
        <LoadingState rows={2} />
      ) : total === 0 ? (
        <EmptyState compact title={`Sem projetos com obra em ${year}.`} />
      ) : (
        <>
          <div className="home-kpi__value">
            <span data-testid="kpi-projects-year">{total}</span>
            <span className="home-kpi__target"> projetos</span>
          </div>
          <div className="home-status__bar" aria-hidden="true">
            {ordered.map((point) => (
              <span
                key={point.key}
                className={`home-status__segment home-status-${point.key}`}
                style={{ flexGrow: point.count }}
                title={`${point.label}: ${point.count}`}
              />
            ))}
          </div>
          <ul className="home-status__legend">
            {ordered.map((point) => (
              <li key={point.key} className={`home-status-${point.key}`}>
                <span className="home-status__dot" aria-hidden="true" />
                <span className="home-status__label">{point.label}</span>
                <strong>{point.count}</strong>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

// --- 5. Trabalho em curso (kWp em construção e em preparação) ---------------

function PipelineCard({ data, error }: { data: GoalChartData | null; error: string | null }) {
  const rows = [
    { code: "construcao", label: "Em construção" },
    { code: "preparacao", label: "Em preparação" },
  ].map((row) => {
    const point = data?.points.find((p) => p.key === row.code);
    return { ...row, kwp: point?.value ?? 0, count: point?.count ?? 0 };
  });
  const total = rows.reduce((sum, row) => sum + row.kwp, 0);
  return (
    <section className="card home-kpi" aria-label="kWp em construção e em preparação">
      <div className="home-kpi__title">Trabalho em curso</div>
      {error ? (
        <Alert tone="danger">{error}</Alert>
      ) : !data ? (
        <LoadingState rows={2} />
      ) : (
        <>
          <div className="home-kpi__value">
            <span data-testid="kpi-pipeline-kwp">{formatNumber(total, 1)}</span>
            <span className="home-kpi__target"> kWp</span>
          </div>
          <div className="home-status__bar" aria-hidden="true">
            {rows.map((row) => (
              <span key={row.code} className={`home-status__segment home-status-${row.code}`} style={{ flexGrow: row.kwp }} />
            ))}
          </div>
          <ul className="home-status__legend">
            {rows.map((row) => (
              <li key={row.code} className={`home-status-${row.code}`}>
                <span className="home-status__dot" aria-hidden="true" />
                <span className="home-status__label">
                  {row.label} <span className="muted">({row.count} {row.count === 1 ? "obra" : "obras"})</span>
                </span>
                <strong>{formatNumber(row.kwp, 1)} kWp</strong>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

// --- 2. Obras -----------------------------------------------------------------

function daysLabel(days: number): string {
  return `${days} ${days === 1 ? "dia útil" : "dias úteis"}`;
}

const SCHEDULE_HINTS = {
  on_track: "Dentro do prazo previsto",
  attention: "No limite do prazo (até 2 dias úteis acima do previsto)",
  late: "Atrasada (3 ou mais dias úteis acima do previsto)",
} as const;

// Obra a decorrer: início e dias úteis em obra face aos previstos, com cor
// (verde antes do previsto, amarelo até +2, vermelho a partir de +3).
// Próxima obra: início previsto e duração prevista em dias úteis.
function WorkTiming({ project, upcoming, late }: { project: DashboardWorkProject; upcoming: boolean; late: boolean }) {
  const start = project.expected_start_date;
  const planned = project.work_days_planned ?? null;
  if (!start) return <span className="muted">Sem data de início</span>;
  if (upcoming) {
    return (
      <>
        <span className={late ? "home-work__late" : undefined} title={late ? "O início previsto já passou" : undefined}>
          Início {formatDatePt(start)}
        </span>
        {" · "}
        {planned !== null ? `duração prevista ${daysLabel(planned)}` : "duração por definir"}
      </>
    );
  }
  const elapsed = project.work_days_elapsed ?? 0;
  const status = project.schedule_status ?? null;
  return (
    <>
      Início {formatDatePt(start)}
      {" · "}
      <span
        className={`home-work__days${status ? ` home-work__days--${status}` : ""}`}
        title={status ? SCHEDULE_HINTS[status] : "Sem fim de obra previsto"}
        data-schedule={status ?? "none"}
      >
        {daysLabel(elapsed)} em obra
        {planned !== null && ` / ${planned} previstos`}
      </span>
    </>
  );
}

function WorkList({
  projects,
  emptyTitle,
  today,
  showStart,
}: {
  projects: DashboardWorkProject[];
  emptyTitle: string;
  today: string;
  showStart?: boolean;
}) {
  if (projects.length === 0) return <EmptyState compact title={emptyTitle} />;
  return (
    <>
      <ul className="list home-works">
        {projects.slice(0, WORK_LIST_LIMIT).map((project) => {
          const late = showStart && project.expected_start_date !== null && project.expected_start_date < today;
          const crew = project.team_display_name ?? project.installer_display_name;
          return (
            <li key={project.id} className="home-work">
              <div className="home-work__main">
                <Link className="list__title" to={`/projects/${project.id}`}>
                  {project.name}
                </Link>
                <div className="list__meta">
                  {project.pm_display_name ? <>PM: <EntityTag kind="person" name={project.pm_display_name} /></> : "Sem PM atribuído"}
                  {" · "}
                  {crew ? <EntityTag kind="installer" name={project.installer_display_name}>{crew}</EntityTag> : "sem instalador"}
                </div>
                <div className="list__meta home-work__timing">
                  <WorkTiming project={project} upcoming={Boolean(showStart)} late={Boolean(late)} />
                </div>
              </div>
              <div className="home-work__side">
                <span className="home-work__kwp">
                  {project.power_kwp != null ? `${formatNumber(project.power_kwp, 1)} kWp` : <span className="muted">— kWp</span>}
                </span>
              </div>
            </li>
          );
        })}
      </ul>
      {projects.length > WORK_LIST_LIMIT && (
        <div className="list-more">
          <Link to="/projects">Ver todos ({projects.length})</Link>
        </div>
      )}
    </>
  );
}

// --- 4. Semana (calendário de planeamento) -----------------------------------

const WEEKDAY_SHORT = ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"];

function timeOf(isoDateTime: string): string {
  return new Intl.DateTimeFormat("pt-PT", { timeZone: "Europe/Lisbon", hour: "2-digit", minute: "2-digit" }).format(new Date(isoDateTime));
}

function eventPeople(event: CalendarEvent): string[] {
  const names = event.responsible_display_names?.length
    ? event.responsible_display_names
    : event.assigned_to_display_names?.length
      ? event.assigned_to_display_names
      : event.assigned_to_display_name
        ? [event.assigned_to_display_name]
        : [];
  return [...new Set(names)];
}

function WeekAgenda({
  weekStart,
  today,
  events,
  holidays,
  error,
}: {
  weekStart: string;
  today: string;
  events: CalendarEvent[] | null;
  holidays: Holiday[];
  error: string | null;
}) {
  const days = useMemo(() => Array.from({ length: 7 }, (_, index) => addDaysIso(weekStart, index)), [weekStart]);
  const byDay = useMemo(() => {
    const map = new Map<string, CalendarEvent[]>();
    for (const day of days) {
      const start = lisbonWallClockToIso(`${day}T00:00`);
      const end = lisbonWallClockToIso(`${addDaysIso(day, 1)}T00:00`);
      map.set(
        day,
        (events ?? [])
          .filter((event) => event.status !== "cancelado" && event.starts_at < end && event.ends_at > start)
          .sort((a, b) => a.starts_at.localeCompare(b.starts_at) || a.id.localeCompare(b.id))
      );
    }
    return map;
  }, [days, events]);
  const holidaysByDay = useMemo(() => {
    const map = new Map<string, Holiday[]>();
    for (const holiday of holidays) if (holiday.is_active) map.set(holiday.date, [...(map.get(holiday.date) ?? []), holiday]);
    return map;
  }, [holidays]);
  // O fim de semana só aparece quando tem alguma coisa marcada.
  const visibleDays = days.filter((day, index) => index < 5 || (byDay.get(day) ?? []).length > 0 || holidaysByDay.has(day));
  const total = days.reduce((sum, day) => sum + (byDay.get(day) ?? []).length, 0);

  return (
    <Card
      title={`Deslocações e tarefas da semana${events ? ` (${total})` : ""}`}
      icon="truck"
      tone="info"
      actions={
        <Link to="/planning" className="btn btn--sm btn--ghost">
          Abrir planeamento
        </Link>
      }
      flush
    >
      {error ? (
        <Alert tone="danger">{error}</Alert>
      ) : events === null ? (
        <LoadingState rows={3} />
      ) : (
        <div className="home-week" style={{ gridTemplateColumns: `repeat(${visibleDays.length}, minmax(0, 1fr))` }}>
          {visibleDays.map((day) => {
            const index = days.indexOf(day);
            const dayEvents = byDay.get(day) ?? [];
            const dayHolidays = holidaysByDay.get(day) ?? [];
            return (
              <div
                key={day}
                className={`home-week__day${day === today ? " home-week__day--today" : ""}${day < today ? " home-week__day--past" : ""}${dayHolidays.length ? " home-week__day--holiday" : ""}`}
                data-testid="home-week-day"
              >
                <div className="home-week__header">
                  <span>{WEEKDAY_SHORT[index]}</span>
                  <span className="home-week__date">{day.slice(8, 10)}/{day.slice(5, 7)}</span>
                </div>
                {dayHolidays.map((holiday) => (
                  <div key={holiday.id} className="home-week__holiday">
                    <Icon name="flag" size={11} /> {holiday.name}
                  </div>
                ))}
                {dayEvents.length === 0 && dayHolidays.length === 0 && <div className="home-week__empty">—</div>}
                {dayEvents.map((event) => {
                  const people = eventPeople(event);
                  return (
                    <Link
                      key={`${day}-${event.id}`}
                      to={event.project_id && !event.project_context_hidden ? `/projects/${event.project_id}` : "/planning"}
                      className="home-week__event"
                      style={{ borderLeftColor: event.category_color ?? "var(--brand)" }}
                      title={[event.title, event.project_name, people.join(", ")].filter(Boolean).join(" · ")}
                    >
                      <span className="home-week__time">{day === lisbonDay(event.starts_at) ? timeOf(event.starts_at) : "cont."}</span>
                      <span className="home-week__event-title">{event.title}</span>
                      {event.project_name && !event.project_context_hidden && <span className="home-week__event-meta">{event.project_name}</span>}
                      {people.length > 0 && <span className="home-week__event-meta">{people.join(", ")}</span>}
                    </Link>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}

function lisbonDay(isoDateTime: string): string {
  return todayIsoLisbon(new Date(isoDateTime));
}

// --- Página -------------------------------------------------------------------

export default function Home() {
  const { me, can } = useSession();
  const canSeePerformance = can("performance.view_all") || can("performance.view_own");
  const canSeeCalendar = can("calendar.view");
  const canManageGoals = can("performance.manage_goals");
  const today = todayIsoLisbon();
  const year = Number(today.slice(0, 4));
  const weekStart = mondayOf(today);

  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [works, setWorks] = useState<DashboardWorks | null>(null);
  const [worksError, setWorksError] = useState<string | null>(null);
  const [performance, setPerformance] = useState<PerformanceSummary | null>(null);
  const [performanceError, setPerformanceError] = useState<string | null>(null);
  const [statusData, setStatusData] = useState<GoalChartData | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [pipeline, setPipeline] = useState<GoalChartData | null>(null);
  const [pipelineError, setPipelineError] = useState<string | null>(null);
  const [events, setEvents] = useState<CalendarEvent[] | null>(null);
  const [eventsError, setEventsError] = useState<string | null>(null);
  const [holidays, setHolidays] = useState<Holiday[]>([]);

  const load = useCallback(() => {
    setError(null);
    setSummary(null);
    setWorks(null);
    setWorksError(null);
    setPerformance(null);
    setPerformanceError(null);
    setStatusData(null);
    setStatusError(null);
    setPipeline(null);
    setPipelineError(null);
    setEvents(null);
    setEventsError(null);
    getDashboardSummary()
      .then(setSummary)
      .catch((e) => setError(errorMessage(e, "Não foi possível contactar o servidor.")));
    getDashboardWorks()
      .then(setWorks)
      .catch((e) => setWorksError(errorMessage(e, "Não foi possível carregar as obras.")));
    if (canSeePerformance) {
      getPerformanceSummary({ year, period_type: "year" })
        .then(setPerformance)
        .catch((e) => setPerformanceError(errorMessage(e, "Não foi possível carregar as metas do ano.")));
      previewGoalChart({
        chart_type: "bar",
        metric: "projects",
        group_by: "lifecycle_status",
        filters: { lifecycle_statuses: [], construction_years: [year], installer_ids: [], pm_person_ids: [], active: "all" },
      })
        .then(setStatusData)
        .catch((e) => setStatusError(errorMessage(e, "Não foi possível carregar os projetos por estado.")));
      previewGoalChart({
        chart_type: "bar",
        metric: "kwp",
        group_by: "lifecycle_status",
        filters: { lifecycle_statuses: ["construcao", "preparacao"], construction_years: [], installer_ids: [], pm_person_ids: [], active: "active" },
      })
        .then(setPipeline)
        .catch((e) => setPipelineError(errorMessage(e, "Não foi possível carregar os kWp em curso.")));
    }
    if (canSeeCalendar) {
      listCalendarEvents({
        starts_from: lisbonWallClockToIso(`${weekStart}T00:00`),
        starts_to: lisbonWallClockToIso(`${addDaysIso(weekStart, 7)}T00:00`),
      })
        .then(setEvents)
        .catch((e) => setEventsError(errorMessage(e, "Não foi possível carregar o planeamento da semana.")));
      listHolidays(weekStart, addDaysIso(weekStart, 6))
        .then(setHolidays)
        .catch(() => setHolidays([]));
    }
  }, [canSeeCalendar, canSeePerformance, weekStart, year]);

  useEffect(load, [load]);

  const upcoming = useMemo(() => {
    const limit = addDaysIso(today, UPCOMING_DAYS);
    return (works?.preparation ?? []).filter((project) => project.expected_start_date !== null && project.expected_start_date <= limit);
  }, [today, works]);

  const firstName = me?.display_name?.split(" ")[0];
  const title = firstName ? `${greeting()}, ${firstName}` : "Painel de operações";

  if (error) {
    return (
      <>
        <PageHeader title="Painel de operações" />
        <div className="card">
          <ErrorState message={error} onRetry={load} />
        </div>
      </>
    );
  }

  if (!summary) {
    return (
      <>
        <PageHeader title={title} subtitle="A carregar os indicadores…" />
        <div className="card">
          <LoadingState rows={4} />
        </div>
      </>
    );
  }

  if (summary.scope === "none") {
    return (
      <>
        <PageHeader title={title} />
        {(summary.pending_absences_count ?? 0) > 0 && (
          <div className="grid grid--stats section-gap" aria-label="Pedidos pendentes">
            <StatCard label="Férias por aprovar" value={summary.pending_absences_count ?? 0} icon="calendar" tone="warning" to="/vacations?status=pendente" alert />
          </div>
        )}
        <div className="card">
          <EmptyState
            icon="lock"
            title="Sem projetos visíveis para o seu perfil"
            text="O seu perfil não tem permissão para ver projetos ou tarefas. Fale com um administrador se precisar de acesso."
          />
        </div>
      </>
    );
  }

  const yearly = performance?.yearly.find((entry) => entry.year === year);
  const kwpGoal = performance ? pickYearGoal(performance.goals, ["kwp", "power_installed"]) : null;
  const installationsGoal = performance ? pickYearGoal(performance.goals, ["installations", "projects_completed"]) : null;

  return (
    <div className="home-overview">
      <PageHeader
        title={title}
        subtitle={
          <>
            {summary.scope === "own" ? "Os seus projetos" : "Visão geral da operação"} · {year} · semana de {formatDatePt(weekStart)} a{" "}
            {formatDatePt(addDaysIso(weekStart, 6))}
          </>
        }
        actions={
          <button type="button" className="btn" onClick={load}>
            <Icon name="refresh" size={16} /> Atualizar
          </button>
        }
      />

      {(summary.pending_absences_count ?? 0) > 0 && (
        <div className="home-overview__pending">
          <StatCard
            label="Férias por aprovar"
            value={summary.pending_absences_count ?? 0}
            icon="calendar"
            tone="warning"
            to="/vacations?status=pendente"
            alert
          />
        </div>
      )}

      {canSeePerformance && (
        <section className="home-overview__kpis" aria-label={`Indicadores de ${year}`}>
          {performanceError ? (
            <Alert tone="danger">{performanceError}</Alert>
          ) : !performance ? (
            <>
              <div className="card"><LoadingState rows={2} /></div>
              <div className="card"><LoadingState rows={2} /></div>
            </>
          ) : (
            <>
              <KpiCard
                title={`kWp construídos em ${year}`}
                unit="kWp"
                decimals={1}
                realized={kwpGoal ? toNumber(kwpGoal.realized) : toNumber(yearly?.kwp)}
                goal={kwpGoal}
                canManageGoals={canManageGoals}
              />
              <KpiCard
                title={`Instalações construídas em ${year}`}
                unit="instalações"
                decimals={0}
                realized={installationsGoal ? toNumber(installationsGoal.realized) : toNumber(yearly?.installations)}
                goal={installationsGoal}
                canManageGoals={canManageGoals}
              />
            </>
          )}
          <PipelineCard data={pipeline} error={pipelineError} />
          <StatusBreakdown year={year} data={statusData} error={statusError} />
        </section>
      )}

      <div className="grid grid--2 section-gap">
        <Card title={`Obras a decorrer${works ? ` (${works.construction.length})` : ""}`} icon="activity" tone="brand" flush>
          {worksError ? (
            <Alert tone="danger">{worksError}</Alert>
          ) : !works ? (
            <LoadingState rows={3} />
          ) : (
            <WorkList projects={works.construction} emptyTitle="Nenhuma obra a decorrer." today={today} />
          )}
        </Card>
        <Card title={`A começar nas próximas 2 semanas${works ? ` (${upcoming.length})` : ""}`} icon="flag" tone="info" flush>
          {worksError ? (
            <Alert tone="danger">{worksError}</Alert>
          ) : !works ? (
            <LoadingState rows={3} />
          ) : (
            <WorkList projects={upcoming} emptyTitle="Nenhuma obra prevista para as próximas 2 semanas." today={today} showStart />
          )}
        </Card>
      </div>

      {canSeeCalendar && (
        <div className="section-gap">
          <WeekAgenda weekStart={weekStart} today={today} events={events} holidays={holidays} error={eventsError} />
        </div>
      )}

      <p className="small muted section-gap">
        Construída = comissionamento concluído no ano. Metas anuais definidas em{" "}
        <Link to="/performance">Metas e indicadores</Link>. Projetos do ano por ano de construção (fim de obra ou, sem
        este, início).
      </p>
    </div>
  );
}
