import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "../test/render";
import GoalCharts from "./GoalCharts";

const api = vi.hoisted(() => ({
  listGoalCharts: vi.fn(),
  getGoalChartData: vi.fn(),
  previewGoalChart: vi.fn(),
  createGoalChart: vi.fn(),
  listInstallers: vi.fn(),
  getLifecycleStatuses: vi.fn(),
}));

vi.mock("../api/client", async () => {
  const actual = await vi.importActual<typeof import("../api/client")>("../api/client");
  return { ...actual, ...api };
});

const DATA = { points: [{ key: "preparacao", label: "Preparação", value: 3, count: 3 }], available_years: [2025], project_count: 3 };
const CHART = {
  id: "c1",
  title: "Projetos por estado",
  chart_type: "bar",
  metric: "projects",
  group_by: "lifecycle_status",
  filters: { lifecycle_statuses: [], construction_years: [], installer_ids: [], pm_person_ids: [], active: "active" },
  sort_order: 0,
  updated_at: "2026-11-27T10:00:00Z",
};

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
  api.listGoalCharts.mockResolvedValue([CHART]);
  api.getGoalChartData.mockResolvedValue(DATA);
  api.previewGoalChart.mockResolvedValue(DATA);
  api.listInstallers.mockResolvedValue([]);
  api.getLifecycleStatuses.mockResolvedValue([{ code: "preparacao", label: "Preparação" }]);
});

describe("GoalCharts", () => {
  it("mostra as visualizações a quem só vê, sem botões de gestão", async () => {
    renderWithProviders(<GoalCharts canManage={false} people={[]} />);
    expect(await screen.findByRole("img", { name: "Projetos por estado" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Nova visualização/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Editar Projetos por estado" })).not.toBeInTheDocument();
  });

  it("o Chefe cria uma visualização circular filtrada por ano", async () => {
    api.createGoalChart.mockResolvedValue({ ...CHART, id: "c2" });
    renderWithProviders(<GoalCharts canManage people={[]} />);
    fireEvent.click(await screen.findByRole("button", { name: /Nova visualização/ }));
    fireEvent.change(screen.getByLabelText("Nome *"), { target: { value: "kWp por ano" } });
    fireEvent.change(screen.getByLabelText("Tipo de gráfico"), { target: { value: "pie" } });
    fireEvent.change(screen.getByLabelText("Valor"), { target: { value: "kwp" } });
    fireEvent.click(await screen.findByRole("checkbox", { name: "2025" }));
    fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
    await waitFor(() =>
      expect(api.createGoalChart).toHaveBeenCalledWith({
        title: "kWp por ano",
        chart_type: "pie",
        metric: "kwp",
        group_by: "lifecycle_status",
        filters: { lifecycle_statuses: [], construction_years: [2025], installer_ids: [], pm_person_ids: [], active: "active", cumulative: false },
      }),
    );
  });

  it("oferece o acumulado desde o primeiro ano só ao agrupar por ano de construção", async () => {
    api.createGoalChart.mockResolvedValue({ ...CHART, id: "c3" });
    renderWithProviders(<GoalCharts canManage people={[]} />);
    fireEvent.click(await screen.findByRole("button", { name: /Nova visualização/ }));
    expect(screen.queryByRole("radio", { name: "Acumulado desde o primeiro ano até hoje" })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Agrupar por"), { target: { value: "construction_year" } });
    fireEvent.click(screen.getByRole("radio", { name: "Acumulado desde o primeiro ano até hoje" }));
    fireEvent.change(screen.getByLabelText("Nome *"), { target: { value: "kWp acumulados" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
    await waitFor(() =>
      expect(api.createGoalChart).toHaveBeenCalledWith(
        expect.objectContaining({ group_by: "construction_year", filters: expect.objectContaining({ cumulative: true }) }),
      ),
    );
  });
});
