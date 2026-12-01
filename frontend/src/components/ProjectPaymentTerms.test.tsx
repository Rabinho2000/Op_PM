import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectCosts } from "../api/client";
import ProjectPaymentTerms from "./ProjectPaymentTerms";

const api = vi.hoisted(() => ({ updatePaymentTerms: vi.fn(), previewContractTerms: vi.fn() }));
vi.mock("../api/client", async () => {
  const actual = await vi.importActual<typeof import("../api/client")>("../api/client");
  return { ...actual, ...api };
});

const BASE = {
  currency: "EUR",
  categories: [],
  expected_cost_total: null,
  sale_price: "10000.00",
  sale_price_source: "manual",
  expected_margin: null,
  expected_margin_pct: null,
  updated_at: null,
  updated_by: null,
  can_edit: true,
  can_edit_actual: true,
  actual_costs: [],
  actual_cost_total: null,
  payment_terms: null,
} as ProjectCosts;

const WITH_TERMS: ProjectCosts = {
  ...BASE,
  payment_terms: {
    milestones: [
      { code: "adjudicacao", label: "Adjudicação", pct: "20.00", amount: "2000.00", invoiced: true, received: true },
      { code: "entrada_obra", label: "Entrada de Obra", pct: "50.00", amount: "5000.00", invoiced: true, received: false },
      { code: "fim_obra", label: "Fim de Obra", pct: "25.00", amount: "2500.00", invoiced: false, received: false },
      { code: "certificado_final", label: "Certificado final", pct: "5.00", amount: "500.00", invoiced: false, received: false },
    ],
    total_pct: "100.00",
    source: "manual",
    file_name: "",
    updated_at: "2026-11-30T10:00:00Z",
    updated_by: "Financeiro Sintético",
  },
};

beforeEach(() => {
  api.updatePaymentTerms.mockReset();
  api.previewContractTerms.mockReset();
});

describe("Faturação por marco", () => {
  it("define as % do contrato; só grava quando somam 100 %", async () => {
    api.updatePaymentTerms.mockResolvedValue(WITH_TERMS);
    const onChanged = vi.fn();
    render(<ProjectPaymentTerms projectId="proj-1" costs={BASE} onChanged={onChanged} />);
    expect(screen.getByText("Ainda sem % por marco")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Definir %" }));
    fireEvent.change(screen.getByLabelText("Adjudicação (%)"), { target: { value: "20" } });
    fireEvent.change(screen.getByLabelText("Entrada de Obra (%)"), { target: { value: "50" } });
    fireEvent.change(screen.getByLabelText("Fim de Obra (%)"), { target: { value: "25" } });
    expect(screen.getByRole("status")).toHaveTextContent("tem de somar 100 %");
    expect(screen.getByRole("button", { name: "Guardar" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Certificado final (%)"), { target: { value: "5" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
    await waitFor(() =>
      expect(api.updatePaymentTerms).toHaveBeenCalledWith("proj-1", {
        adjudicacao_pct: "20.00",
        entrada_obra_pct: "50.00",
        fim_obra_pct: "25.00",
        pos_entrega_pct: "0.00",
        certificado_final_pct: "5.00",
      }),
    );
    expect(onChanged).toHaveBeenCalledWith(WITH_TERMS);
  });

  it("mostra % , valor e estado de cada marco", () => {
    render(<ProjectPaymentTerms projectId="proj-1" costs={{ ...WITH_TERMS, can_edit: false }} onChanged={vi.fn()} />);
    const row = (label: string) => screen.getByRole("rowheader", { name: label }).closest("tr") as HTMLElement;
    const text = (label: string) => row(label).textContent?.replace(/\s+/g, " ");
    expect(text("Entrada de Obra")).toBe("Entrada de Obra50 %5 000,00 €Fatura emitida");
    expect(text("Adjudicação")).toBe("Adjudicação20 %2 000,00 €Pago");
    expect(screen.queryByRole("button", { name: /Editar %/ })).not.toBeInTheDocument();
  });

  it("lê as % do contrato, mostra as parcelas e grava com o preço do contrato", async () => {
    api.previewContractTerms.mockResolvedValue({
      file_name: "contrato-sintetico.pdf",
      status: "ok",
      price: "123400",
      current_sale_price: "10000.00",
      milestones: { adjudicacao: "15", entrada_obra: "25", fim_obra: "40", pos_entrega: "15", certificado_final: "5" },
      parcels: [
        { letter: "a", pct: "15", text: "15% a título de adiantamento, no prazo", milestone: "adjudicacao", milestone_label: "Adjudicação" },
        { letter: "d", pct: "15", text: "15% decorridos 30 dias após a entrega da Obra", milestone: "pos_entrega", milestone_label: "30 dias após entrega" },
      ],
      messages: ["Parcela d) 60 dias após a entrega: a app fatura este marco 30 dias depois da entrega."],
    });
    api.updatePaymentTerms.mockResolvedValue(WITH_TERMS);
    render(<ProjectPaymentTerms projectId="proj-1" costs={BASE} onChanged={vi.fn()} />);
    const file = new File(["%PDF"], "contrato-sintetico.pdf", { type: "application/pdf" });
    fireEvent.change(screen.getByTestId("contract-input"), { target: { files: [file] } });
    await waitFor(() => expect(screen.getByLabelText("30 dias após entrega (%)")).toHaveValue("15"));
    expect(screen.getByLabelText("Fim de Obra (%)")).toHaveValue("40");
    expect(api.previewContractTerms).toHaveBeenCalledWith("proj-1", file);
    expect(screen.getByText(/60 dias após a entrega/)).toBeInTheDocument();
    // Já há preço de venda diferente: não o substitui sem confirmação.
    const price = screen.getByRole("checkbox", { name: /Usar o preço do contrato/ });
    expect(price).not.toBeChecked();
    fireEvent.click(price);
    fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
    await waitFor(() =>
      expect(api.updatePaymentTerms).toHaveBeenCalledWith("proj-1", {
        adjudicacao_pct: "15.00",
        entrada_obra_pct: "25.00",
        fim_obra_pct: "40.00",
        pos_entrega_pct: "15.00",
        certificado_final_pct: "5.00",
        source: "contrato",
        file_name: "contrato-sintetico.pdf",
        sale_price: "123400",
      }),
    );
  });
});
