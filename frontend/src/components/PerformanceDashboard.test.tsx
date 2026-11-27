import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "../test/render";
import PerformanceDashboard, { WIDGET_LABELS } from "./PerformanceDashboard";

const api = vi.hoisted(() => ({
  listGoalCharts: vi.fn(),
  getPerformanceDashboard: vi.fn(),
  savePerformanceDashboard: vi.fn(),
  resetPerformanceDashboard: vi.fn(),
  listInstallers: vi.fn(),
  getGoalChartData: vi.fn(),
}));

vi.mock("../api/client", async () => {
  const actual = await vi.importActual<typeof import("../api/client")>("../api/client");
  return { ...actual, ...api };
});

function renderDashboard(canManage: boolean) {
  return renderWithProviders(
    <PerformanceDashboard canManage={canManage} people={[]} renderWidget={({ widget }) => <div>Bloco {WIDGET_LABELS[widget.kind]}</div>} />,
  );
}

const order = () => screen.getAllByTestId("perf-widget").map((item) => item.getAttribute("data-widget"));

describe("PerformanceDashboard", () => {
  beforeEach(() => {
    Object.values(api).forEach((fn) => fn.mockReset());
    api.listGoalCharts.mockResolvedValue([]);
    api.getPerformanceDashboard.mockResolvedValue({ widgets: null });
    api.listInstallers.mockResolvedValue([]);
    api.savePerformanceDashboard.mockImplementation((widgets) => Promise.resolve({ widgets }));
  });

  it("mostra a disposição guardada, igual para todos, sem botão de edição para quem não gere metas", async () => {
    api.getPerformanceDashboard.mockResolvedValue({
      widgets: [
        { id: "yearly", kind: "yearly", width: 1, height: "s" },
        { id: "portfolio", kind: "portfolio", width: 3, height: "l" },
      ],
    });
    renderDashboard(false);
    await screen.findByText("Bloco Instalações e kWp por ano");
    expect(order()).toEqual(["yearly", "portfolio"]);
    expect(screen.getAllByTestId("perf-widget")[1]).toHaveStyle({ gridColumn: "span 3" });
    expect(screen.queryByRole("button", { name: /Editar painel/ })).not.toBeInTheDocument();
  });

  it("deixa o Chefe mover, redimensionar, esconder e voltar a adicionar blocos e grava para todos", async () => {
    renderDashboard(true);
    await screen.findByText("Bloco Portefólio por estado");
    fireEvent.click(screen.getByRole("button", { name: /Editar painel/ }));

    fireEvent.change(screen.getByLabelText("Largura de Portefólio por estado"), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText("Altura de Portefólio por estado"), { target: { value: "l" } });
    fireEvent.click(screen.getByRole("button", { name: "Mover Portefólio por estado para trás" }));
    expect(order().indexOf("portfolio")).toBe(3);

    fireEvent.click(screen.getByRole("button", { name: "Esconder Tarefas concluídas por semana" }));
    expect(order()).not.toContain("weekly_tasks");
    fireEvent.change(screen.getByLabelText("Adicionar ao painel"), { target: { value: "weekly_tasks" } });
    expect(order()[order().length - 1]).toBe("weekly_tasks");

    fireEvent.change(screen.getByLabelText("Valor de Construído ao longo do ano"), { target: { value: "installations" } });

    fireEvent.click(screen.getByRole("button", { name: "Guardar painel" }));
    await waitFor(() => expect(api.savePerformanceDashboard).toHaveBeenCalled());
    const widgets = api.savePerformanceDashboard.mock.calls[0][0];
    expect(widgets.find((w: { id: string }) => w.id === "portfolio")).toMatchObject({ width: 1, height: "l" });
    expect(widgets.find((w: { id: string }) => w.id === "kwp_cumulative").settings.metric).toBe("installations");
    expect(await screen.findByRole("button", { name: /Editar painel/ })).toBeInTheDocument();
  });

  it("arrasta um bloco, que segue o cursor, para o lugar de outro", async () => {
    renderDashboard(true);
    await screen.findByText("Bloco Portefólio por estado");
    fireEvent.click(screen.getByRole("button", { name: /Editar painel/ }));
    const first = screen.getAllByTestId("perf-widget")[0];
    const original = document.elementsFromPoint;
    document.elementsFromPoint = () => [first];

    // O jsdom não tem PointerEvent: usa-se MouseEvent com o tipo pointer*.
    fireEvent(screen.getByLabelText("Arrastar Instalações e kWp por ano"), new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 0, clientY: 0 }));
    expect(document.querySelector(".perf-dash__ghost")).toHaveTextContent("Bloco Instalações e kWp por ano");
    expect(document.querySelector(".perf-dash__placeholder")).not.toBeNull();
    fireEvent(window, new MouseEvent("pointermove", { clientX: 0, clientY: 300 }));
    expect(order()[0]).toBe("yearly");
    fireEvent(window, new MouseEvent("pointerup", {}));
    expect(document.querySelector(".perf-dash__ghost")).toBeNull();
    expect(order()[0]).toBe("yearly");
    document.elementsFromPoint = original;
  });

  it("estica e encolhe um bloco arrastando a pega do canto", async () => {
    renderDashboard(true);
    await screen.findByText("Bloco Portefólio por estado");
    fireEvent.click(screen.getByRole("button", { name: /Editar painel/ }));
    const grid = screen.getAllByTestId("perf-widget")[0].parentElement!;
    Object.defineProperty(grid, "clientWidth", { value: 1254, configurable: true }); // 4 colunas de 300 px + 3 × 18
    const corner = screen.getByLabelText("Esticar ou encolher Portefólio por estado");
    // O jsdom não tem PointerEvent: usa-se MouseEvent com o tipo pointer*.
    fireEvent(corner, new MouseEvent("pointerdown", { bubbles: true, clientX: 600, clientY: 600 }));
    fireEvent(window, new MouseEvent("pointermove", { clientX: 600 + 318, clientY: 600 + 120 }));
    fireEvent(window, new MouseEvent("pointerup", {}));

    const item = screen.getAllByTestId("perf-widget").find((el) => el.getAttribute("data-widget") === "portfolio")!;
    expect(item).toHaveStyle({ gridColumn: "span 3" });
    expect(item.style.getPropertyValue("--perf-h")).toBe("380px");
    expect(screen.getByLabelText("Altura de Portefólio por estado")).toHaveValue("custom");

    fireEvent.click(screen.getByRole("button", { name: "Guardar painel" }));
    await waitFor(() => expect(api.savePerformanceDashboard).toHaveBeenCalled());
    expect(api.savePerformanceDashboard.mock.calls[0][0].find((w: { id: string }) => w.id === "portfolio")).toMatchObject({ width: 3, height_px: 380 });
  });
});
