import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ActivityPersonReport, ActivityReport as Report } from "../api/client";
import { makeMe } from "../test/fixtures";
import { renderWithProviders } from "../test/render";
import ActivityReport from "./ActivityReport";

const api = vi.hoisted(() => ({ getActivityReport: vi.fn() }));

vi.mock("../api/client", async () => {
  const actual = await vi.importActual<typeof import("../api/client")>("../api/client");
  return { ...actual, ...api };
});

function person(overrides: Partial<ActivityPersonReport> = {}): ActivityPersonReport {
  return {
    person_id: "pm-1",
    name: "PM Sintético Um",
    activity: { counts: { projetos: 4, tarefas: 2, planeamento: 1, material: 3, dados_projeto: 0 }, active_days: 3 },
    projects_by_status: [
      { status: "preparacao", label: "Preparação", count: 2 },
      { status: "construcao", label: "Construção", count: 1 },
    ],
    works_starting: [{ project_id: "p1", project: "Obra Sintética A", date: "2031-03-10" }],
    works_finishing: [],
    status_changes: [{ project_id: "p1", project: "Obra Sintética A", from: "Preparação", to: "Construção", date: "2031-03-11" }],
    tasks_done: [{ title: "Pedir ligação à rede", project: "Obra Sintética A", date: "2031-03-13" }],
    tasks_overdue: 1,
    trips: [
      {
        date: "2031-03-12",
        start: "09:30",
        end: "11:30",
        title: "Visita técnica sintética",
        category: "Visita técnica",
        project: "Obra Sintética A",
        place: "Rua Sintética 1",
        hours: 2,
        km: 122,
      },
    ],
    trips_total: { count: 1, hours: 2, km: 122, km_partial: false },
    ...overrides,
  };
}

function report(overrides: Partial<Report> = {}): Report {
  return {
    period: { kind: "week", start: "2031-03-10", end: "2031-03-16", label: "semana de 10/03/2031 a 16/03/2031" },
    km_configured: true,
    can_view_all: false,
    available_people: [],
    people: [person()],
    ...overrides,
  };
}

describe("Relatório de atividade", () => {
  beforeEach(() => {
    api.getActivityReport.mockReset();
    api.getActivityReport.mockResolvedValue(report());
  });

  it("mostra projetos, tarefas, atividade e deslocações do PM", async () => {
    renderWithProviders(<ActivityReport />, { me: makeMe({ permissions: ["reports.view_own"] }) });
    const section = await screen.findByRole("region", { name: "Relatório de PM Sintético Um" });
    expect(screen.getByText("Semana de 10/03/2031 a 16/03/2031")).toBeInTheDocument();
    expect(within(section).getByText(/Preparação → Construção/)).toBeInTheDocument();
    expect(within(section).getByText("Pedir ligação à rede")).toBeInTheDocument();
    expect(within(section).getByText("Visita técnica sintética")).toBeInTheDocument();
    expect(within(section).getAllByText("122 km").length).toBeGreaterThan(0);
    expect(screen.queryByLabelText("PM")).not.toBeInTheDocument();
    expect(screen.queryByText("Resumo por PM")).not.toBeInTheDocument();
  });

  it("muda entre semana e mês e anda para trás e para a frente", async () => {
    renderWithProviders(<ActivityReport />, { me: makeMe({ permissions: ["reports.view_own"] }) });
    await screen.findByRole("region", { name: /Relatório de/ });
    const first = api.getActivityReport.mock.calls[0][0];
    fireEvent.click(screen.getByRole("button", { name: "Mês" }));
    await waitFor(() => expect(api.getActivityReport).toHaveBeenLastCalledWith(expect.objectContaining({ period: "month" })));
    fireEvent.click(screen.getByRole("button", { name: "Período anterior" }));
    await waitFor(() => expect(api.getActivityReport.mock.lastCall?.[0].date).not.toBe(first.date));
  });

  it("o Chefe escolhe o PM e vê o resumo de todos", async () => {
    api.getActivityReport.mockResolvedValue(
      report({
        can_view_all: true,
        available_people: [
          { person_id: "pm-1", name: "PM Sintético Um" },
          { person_id: "pm-2", name: "PM Sintético Dois" },
        ],
        people: [person(), person({ person_id: "pm-2", name: "PM Sintético Dois", tasks_overdue: 0 })],
      })
    );
    renderWithProviders(<ActivityReport />, { me: makeMe({ permissions: ["reports.view_all"] }) });
    expect(await screen.findByText("Resumo por PM")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("PM"), { target: { value: "pm-2" } });
    await waitFor(() => expect(api.getActivityReport).toHaveBeenLastCalledWith(expect.objectContaining({ personId: "pm-2" })));
  });

  it("explica quando os quilómetros não estão configurados", async () => {
    api.getActivityReport.mockResolvedValue(
      report({ km_configured: false, people: [person({ trips_total: { count: 1, hours: 2, km: null, km_partial: false } })] })
    );
    renderWithProviders(<ActivityReport />, { me: makeMe({ permissions: ["reports.view_own"] }) });
    expect(await screen.findByText(/configurar o ponto de partida/)).toBeInTheDocument();
    expect(screen.getByText("km por configurar")).toBeInTheDocument();
  });
});
