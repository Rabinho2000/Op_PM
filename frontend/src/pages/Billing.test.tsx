import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BillingForecastItem, Project } from "../api/client";
import { ToastProvider } from "../components/Toast";
import { makeMe, makeProject } from "../test/fixtures";
import { renderWithProviders } from "../test/render";
import BillingPage from "./Billing";
import { ProvisionalCertificateBox } from "./ProjectsClickupControls";

const api = vi.hoisted(() => ({ getBillingForecast: vi.fn(), setProjectPaymentState: vi.fn(), updateProjectLicensingData: vi.fn() }));
vi.mock("../api/client", async () => {
  const actual = await vi.importActual<typeof import("../api/client")>("../api/client");
  return { ...actual, ...api };
});

function item(overrides: Partial<BillingForecastItem>): BillingForecastItem {
  return {
    project_id: "p1",
    project_name: "Obra Sintética A",
    client_name: "Cliente Sintético",
    pm_name: "PM Sintético",
    lifecycle_status: "construcao",
    lifecycle_label: "Construção",
    milestone: "entrada_obra",
    milestone_label: "Entrada de Obra",
    state: "faturavel",
    date: null,
    date_source: "estado",
    amount: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 30, 12));
  Object.values(api).forEach((fn) => fn.mockReset());
});
afterEach(() => vi.useRealTimers());

describe("Faturação", () => {
  it("separa o que já se pode faturar, o atrasado, a previsão por mês e sem data; marca fatura emitida", async () => {
    api.getBillingForecast.mockResolvedValue({
      items: [
        item({ amount: "4000.00" }),
        item({ project_id: "p2", project_name: "Obra Sintética B", milestone: "fim_obra", milestone_label: "Fim de Obra", state: "previsto", date: "2026-10-01", date_source: "fim_obra", amount: "2000.00" }),
        item({ project_id: "p3", project_name: "Obra Sintética C", milestone: "entrada_obra", state: "previsto", date: "2027-01-10", date_source: "inicio_obra", amount: "3000.00" }),
        item({ project_id: "p3", project_name: "Obra Sintética C", milestone: "certificado_final", milestone_label: "Certificado final", state: "previsto", date: "2027-04-06", date_source: "estimativa", amount: null }),
        item({ project_id: "p4", project_name: "Obra Sintética D", milestone: "fim_obra", milestone_label: "Fim de Obra", state: "sem_data", date: null, date_source: null }),
      ],
      split: { adjudicacao: "30", entrada_obra: "40", fim_obra: "20", certificado_final: "10" },
      certificate_lag_days: 60,
    });
    api.setProjectPaymentState.mockResolvedValue({});
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    renderWithProviders(<BillingPage />, { me: makeMe({ permissions: ["payment.view", "payment.edit", "project.view_all"] }), route: "/billing" });

    expect(await screen.findByTestId("billing-ready")).toHaveTextContent("1");
    expect(screen.getByText("Previsto com data passada (1)")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "janeiro 2027" })).toHaveTextContent("Obra Sintética C");
    expect(screen.getByRole("region", { name: "abril 2027" })).toHaveTextContent("estimativa");
    expect(screen.getByText("Sem data prevista (1)")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Marcar fatura emitida: Entrada de Obra — Obra Sintética A" }));
    await waitFor(() => expect(api.setProjectPaymentState).toHaveBeenCalledWith("p1", "entrada_obra", { invoiced: true }));
    await waitFor(() => expect(screen.getByTestId("billing-ready")).toHaveTextContent("0"));
    confirm.mockRestore();
  });

  it("sem percentagens por marco não mostra valores", async () => {
    api.getBillingForecast.mockResolvedValue({ items: [item({})], split: {}, certificate_lag_days: 60 });
    renderWithProviders(<BillingPage />, { me: makeMe({ permissions: ["payment.view", "project.view_all"] }), route: "/billing" });
    const table = await screen.findByRole("table");
    expect(within(table).queryByText("Valor")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Fatura emitida/ })).not.toBeInTheDocument();
    expect(screen.getByText(/Os valores aparecem quando/)).toBeInTheDocument();
  });
});

describe("Caixa do certificado provisório DGEG", () => {
  function renderBox(project: Project, onChanged = vi.fn()) {
    render(
      <MemoryRouter>
        <ToastProvider>
          <ProvisionalCertificateBox project={project} onChanged={onChanged} />
        </ToastProvider>
      </MemoryRouter>,
    );
    return onChanged;
  }

  it("marcar grava a data de hoje nos dados de licenciamento", async () => {
    api.updateProjectLicensingData.mockResolvedValue({ provisional_certificate_date: "2026-11-30" });
    const project = makeProject({ provisional_certificate_date: null, can_view_licensing_data: true, can_edit_licensing_data: true });
    const onChanged = renderBox(project);
    fireEvent.click(screen.getByRole("checkbox", { name: `Certificado provisório DGEG — ${project.name}` }));
    await waitFor(() => expect(api.updateProjectLicensingData).toHaveBeenCalledWith(project.id, { provisional_certificate_date: "2026-11-30" }));
    expect(onChanged).toHaveBeenLastCalledWith(expect.objectContaining({ provisional_certificate_date: "2026-11-30" }));
  });

  it("sem permissão fica desativada", () => {
    renderBox(makeProject({ provisional_certificate_date: "2026-11-01", can_view_licensing_data: true, can_edit_licensing_data: false }));
    const box = screen.getByRole("checkbox");
    expect(box).toBeChecked();
    expect(box).toBeDisabled();
  });
});
