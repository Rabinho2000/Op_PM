import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeMe } from "../test/fixtures";
import { renderWithProviders } from "../test/render";
import type { CostsOverview, CostsOverviewProject } from "../api/client";
import CostsPage from "./Costs";

const api = vi.hoisted(() => ({ getCostsOverview: vi.fn() }));
vi.mock("../api/client", async () => {
  const actual = await vi.importActual<typeof import("../api/client")>("../api/client");
  return { ...actual, ...api };
});

function project(overrides: Partial<CostsOverviewProject>): CostsOverviewProject {
  return {
    id: "p",
    name: "Obra",
    client_name: null,
    pm_name: null,
    lifecycle_status: null,
    lifecycle_label: null,
    sale_price: null,
    expected_cost: null,
    expected_margin: null,
    expected_margin_pct: null,
    actual_cost: "0",
    actual_cost_all_time: "0",
    spent_pct: null,
    current_margin: null,
    last_cost_date: null,
    ...overrides,
  };
}

const OVERVIEW: CostsOverview = {
  currency: "EUR",
  date_from: null,
  date_to: null,
  totals: {
    projects_count: 3,
    projects_with_costs: 2,
    sale_price: "30000.00",
    expected_cost: "20000.00",
    expected_margin: "10000.00",
    expected_margin_pct: "33.3",
    actual_cost: "23000.00",
    actual_documents: 3,
    actual_cost_all_time: "23000.00",
  },
  categories: [
    { code: "1_solar_panels", label: "Painéis solares", expected: "12000.00", actual: "15000.00" },
    { code: "2_inverters", label: "Inversores", expected: "0", actual: "0" },
  ],
  months: [{ month: "2026-11", actual: "23000.00", documents: 3 }],
  years: [{ year: 2025, actual: "1000.00", documents: 1 }, { year: 2026, actual: "22000.00", documents: 2 }],
  projects: [
    project({
      id: "a", name: "Obra Sintética A", client_name: "Cliente Sintético", pm_name: "PM Sintético",
      sale_price: "20000.00", expected_cost: "12000.00", expected_margin: "8000.00", expected_margin_pct: "40.0",
      actual_cost: "21000.00", actual_cost_all_time: "21000.00", spent_pct: "175.0", current_margin: "-1000.00",
    }),
    project({
      id: "b", name: "Obra Sintética B", sale_price: "10000.00", expected_cost: "8000.00", expected_margin: "2000.00",
      expected_margin_pct: "20.0", actual_cost: "2000.00", actual_cost_all_time: "2000.00", spent_pct: "25.0", current_margin: "8000.00",
    }),
    project({ id: "c", name: "Obra Sintética Vazia" }),
  ],
};

beforeEach(() => {
  api.getCostsOverview.mockReset();
  api.getCostsOverview.mockResolvedValue(OVERVIEW);
});

function renderPage() {
  return renderWithProviders(<CostsPage />, { me: makeMe({ permissions: ["cost.view", "project.view_all"] }), route: "/costs" });
}

describe("Página Custos", () => {
  it("mostra resumo, categorias e obras com valores, com ligação à obra", async () => {
    renderPage();
    expect(await screen.findByTestId("costs-actual-period")).toHaveTextContent("23 000,00 €");
    expect(screen.getByText("Custo real por ano")).toBeInTheDocument();
    // Categoria sem valores não aparece.
    expect(screen.getByRole("rowheader", { name: "Painéis solares" })).toBeInTheDocument();
    expect(screen.queryByRole("rowheader", { name: "Inversores" })).not.toBeInTheDocument();
    const link = screen.getByRole("link", { name: "Obra Sintética A" });
    expect(link).toHaveAttribute("href", "/projects/a?tab=custos");
    // Obra sem valores escondida por omissão.
    expect(screen.queryByText("Obra Sintética Vazia")).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Só obras com valores"));
    expect(screen.getByText("Obra Sintética Vazia")).toBeInTheDocument();
  });

  it("filtra o período por ano e mês e ordena por coluna", async () => {
    renderPage();
    await screen.findByText("Obra Sintética A");
    fireEvent.change(screen.getByLabelText("Ano"), { target: { value: "2026" } });
    await waitFor(() => expect(api.getCostsOverview).toHaveBeenLastCalledWith({ date_from: "2026-01-01", date_to: "2026-12-31" }));
    expect(await screen.findByText("Custo real por mês · 2026")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Mês"), { target: { value: "2" } });
    await waitFor(() => expect(api.getCostsOverview).toHaveBeenLastCalledWith({ date_from: "2026-02-01", date_to: "2026-02-28" }));

    fireEvent.click(screen.getByRole("button", { name: "% gasto" }));
    const rows = within(screen.getAllByRole("table")[1]).getAllByRole("row");
    expect(rows[1]).toHaveTextContent("Obra Sintética A"); // maior % gasto primeiro
    fireEvent.change(screen.getByLabelText("Procurar"), { target: { value: "sintética b" } });
    expect(screen.queryByRole("link", { name: "Obra Sintética A" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Obra Sintética B" })).toBeInTheDocument();
  });
});
