import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GoalPeriod, PerformanceSummary } from "../api/client";
import { makeMe, makeSummary } from "../test/fixtures";
import { renderWithProviders } from "../test/render";
import type { Perm } from "../generated/permissions";
import Home from "./Home";

const api = vi.hoisted(() => ({
  getDashboardSummary: vi.fn(),
  getDashboardWorks: vi.fn(),
  getPerformanceSummary: vi.fn(),
  previewGoalChart: vi.fn(),
  listCalendarEvents: vi.fn(),
  listHolidays: vi.fn(),
  getLifecycleStatuses: vi.fn(),
}));

vi.mock("../api/client", async () => {
  const actual = await vi.importActual<typeof import("../api/client")>("../api/client");
  return { ...actual, ...api };
});

// Sexta-feira, 27/11/2026 (semana de 23 a 29).
const FIXED_NOW = new Date("2026-11-27T12:00:00.000Z");

function goal(overrides: Partial<GoalPeriod>): GoalPeriod {
  return {
    id: "g1",
    period_type: "year",
    year: 2026,
    quarter: null,
    semester: null,
    month: null,
    metric: "kwp",
    target_value: "500",
    scope: "company",
    pm_person_id: null,
    pm_display_name: null,
    notes: "",
    realized: "120.5",
    percent: 24.1,
    missing: "379.5",
    expected_pace: "450",
    projection: "135",
    pace_status: "behind",
    ...overrides,
  };
}

const PERFORMANCE: PerformanceSummary = {
  goals: [goal({}), goal({ id: "g2", metric: "installations", target_value: "40", realized: "12", expected_pace: "36", projection: "13" })],
  portfolio: {
    not_started: 0,
    in_progress: 0,
    completed: 0,
    kwp_not_started: "0",
    kwp_in_progress: "0",
    kwp_completed: "0",
    certified_count: 0,
    pending_certification_count: 0,
  },
  yearly: [{ year: 2026, installations: "12", kwp: "120.5" }],
  completed_without_date: 0,
  completed_without_date_kwp: "0",
};

const ALL: Perm[] = ["project.view_all", "task.view_all", "performance.view_all", "calendar.view"];

function render(permissions: Perm[] = ALL) {
  return renderWithProviders(<Home />, { me: makeMe({ permissions }) });
}

function work(id: string, name: string, start: string | null = null) {
  return {
    id,
    name,
    expected_start_date: start,
    pm_display_name: "PM Sintético Um",
    installer_display_name: "Instalador Sintético",
    team_display_name: null,
    next_task_title: "Visita técnica",
    next_task_due_date: null,
  };
}

describe("Home (visão geral)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(FIXED_NOW);
    Object.values(api).forEach((fn) => fn.mockReset());
    api.getDashboardSummary.mockResolvedValue(makeSummary());
    api.getDashboardWorks.mockResolvedValue({
      construction: [{ ...work("c1", "Obra Sintética em Curso", "2026-11-23"), power_kwp: 22.5, expected_end_date: "2026-12-04", work_days_planned: 10, work_days_elapsed: 5, schedule_status: "on_track" as const }],
      preparation: [
        { ...work("p1", "Obra Sintética Próxima", "2026-12-04"), expected_end_date: "2026-12-08", work_days_planned: 3 },
        work("p2", "Obra Sintética Distante", "2027-02-01"),
        work("p3", "Obra Sintética Sem Data"),
      ],
    });
    api.getPerformanceSummary.mockResolvedValue(PERFORMANCE);
    api.previewGoalChart.mockImplementation((config: { metric: string }) =>
      Promise.resolve(
        config.metric === "kwp"
          ? {
              points: [
                { key: "construcao", label: "Construção", value: 80.5, count: 3 },
                { key: "preparacao", label: "Preparação", value: 20, count: 2 },
              ],
              available_years: [],
              project_count: 5,
            }
          : {
              points: [
                { key: "construcao", label: "Construção", value: 3, count: 3 },
                { key: "preparacao", label: "Preparação", value: 4, count: 4 },
              ],
              available_years: [2026],
              project_count: 7,
            }
      )
    );
    api.listCalendarEvents.mockResolvedValue([
      {
        id: "e1",
        title: "Deslocação sintética",
        starts_at: "2026-11-25T09:00:00Z",
        ends_at: "2026-11-25T10:00:00Z",
        status: "agendado",
        project_id: "c1",
        project_name: "Obra Sintética em Curso",
        responsible_display_names: ["PM Sintético Um"],
        category_color: "#0e7490",
      },
      { id: "e2", title: "Evento cancelado sintético", starts_at: "2026-11-26T09:00:00Z", ends_at: "2026-11-26T10:00:00Z", status: "cancelado" },
    ]);
    api.listHolidays.mockResolvedValue([]);
    api.getLifecycleStatuses.mockResolvedValue([
      { code: "preparacao", label: "Preparação", flow_position: 1 },
      { code: "construcao", label: "Construção", flow_position: 2 },
    ]);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("mostra kWp e instalações construídas no ano face à meta anual", async () => {
    render();
    expect(await screen.findByText("kWp construídos em 2026")).toBeInTheDocument();
    expect(screen.getByTestId("kpi-kWp")).toHaveTextContent("120,5");
    expect(screen.getByText("/ 500 kWp")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "kWp construídos em 2026: 24% da meta anual" })).toBeInTheDocument();
    expect(screen.getByTestId("kpi-instalações")).toHaveTextContent("12");
    expect(screen.getByRole("progressbar", { name: "Instalações construídas em 2026: 30% da meta anual" })).toBeInTheDocument();
    expect(api.getPerformanceSummary).toHaveBeenCalledWith({ year: 2026, period_type: "year" });
  });

  it("sem meta anual mostra o realizado e o convite para a definir", async () => {
    api.getPerformanceSummary.mockResolvedValue({ ...PERFORMANCE, goals: [] });
    render([...ALL, "performance.manage_goals"]);
    expect(await screen.findByText("kWp construídos em 2026")).toBeInTheDocument();
    expect(screen.getByTestId("kpi-kWp")).toHaveTextContent("120,5");
    expect(screen.getAllByRole("link", { name: "Definir em Metas e indicadores" })).toHaveLength(2);
  });

  it("mostra os kWp em construção e em preparação e os projetos do ano por estado", async () => {
    render();
    expect(await screen.findByTestId("kpi-pipeline-kwp")).toHaveTextContent("100,5");
    const pipeline = screen.getByRole("region", { name: "kWp em construção e em preparação" });
    expect(within(pipeline).getByText("80,5 kWp")).toBeInTheDocument();
    expect(within(pipeline).getByText("20 kWp")).toBeInTheDocument();

    expect(await screen.findByTestId("kpi-projects-year")).toHaveTextContent("7");
    expect(api.previewGoalChart).toHaveBeenCalledWith(
      expect.objectContaining({ metric: "projects", group_by: "lifecycle_status", filters: expect.objectContaining({ construction_years: [2026], active: "all" }) })
    );
    expect(api.previewGoalChart).toHaveBeenCalledWith(
      expect.objectContaining({ metric: "kwp", filters: expect.objectContaining({ lifecycle_statuses: ["construcao", "preparacao"], active: "active" }) })
    );
  });

  it("lista as obras a decorrer e só as que começam nas próximas 2 semanas", async () => {
    render();
    expect(await screen.findByRole("link", { name: "Obra Sintética em Curso" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Obra Sintética Próxima" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Obra Sintética Distante" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Obra Sintética Sem Data" })).not.toBeInTheDocument();
    expect(screen.getByText("A começar nas próximas 2 semanas (1)")).toBeInTheDocument();
    expect(screen.getByText("22,5 kWp")).toBeInTheDocument();
    expect(screen.getByText("Início 04/12/2026")).toBeInTheDocument();
    expect(screen.getByText(/duração prevista 3 dias úteis/)).toBeInTheDocument();
    expect(screen.getByText("Início 23/11/2026", { exact: false })).toBeInTheDocument();
    const days = screen.getByText("5 dias úteis em obra / 10 previstos");
    expect(days).toHaveAttribute("data-schedule", "on_track");
    expect(screen.queryByText(/Próxima tarefa/)).not.toBeInTheDocument();
  });

  it("mostra as deslocações e tarefas da semana do planeamento, sem cancelados", async () => {
    render();
    expect(await screen.findByText("Deslocação sintética")).toBeInTheDocument();
    expect(screen.queryByText("Evento cancelado sintético")).not.toBeInTheDocument();
    expect(screen.getAllByTestId("home-week-day")).toHaveLength(5);
    const [filters] = api.listCalendarEvents.mock.calls[0];
    expect(filters.starts_from.startsWith("2026-11-23")).toBe(true);
    expect(api.listHolidays).toHaveBeenCalledWith("2026-11-23", "2026-11-29");
  });

  it("esconde metas e semana a quem não tem essas permissões", async () => {
    render(["project.view_all", "task.view_all"]);
    expect(await screen.findByRole("link", { name: "Obra Sintética em Curso" })).toBeInTheDocument();
    expect(screen.queryByText("kWp construídos em 2026")).not.toBeInTheDocument();
    expect(screen.queryByText(/Deslocações e tarefas da semana/)).not.toBeInTheDocument();
    expect(api.getPerformanceSummary).not.toHaveBeenCalled();
    expect(api.listCalendarEvents).not.toHaveBeenCalled();
  });

  it("mostra o erro e permite tentar novamente", async () => {
    const { ApiError } = await vi.importActual<typeof import("../api/client")>("../api/client");
    api.getDashboardSummary.mockRejectedValueOnce(new ApiError(500, "Falha sintética."));
    render();
    expect(await screen.findByText("Falha sintética.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Tentar/ }));
    await waitFor(() => expect(api.getDashboardSummary).toHaveBeenCalledTimes(2));
  });

  it("explica quando o perfil não vê projetos (scope none)", async () => {
    api.getDashboardSummary.mockResolvedValue(makeSummary({ scope: "none" }));
    render();
    expect(await screen.findByText("Sem projetos visíveis para o seu perfil")).toBeInTheDocument();
  });
});
