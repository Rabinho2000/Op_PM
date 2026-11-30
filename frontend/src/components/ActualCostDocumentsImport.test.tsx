import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ActualCostDocumentPreview } from "../api/client";
import ActualCostDocumentsImport from "./ActualCostDocumentsImport";

const api = vi.hoisted(() => ({ previewActualCostDocuments: vi.fn(), importActualCostDocuments: vi.fn() }));
vi.mock("../api/client", async () => {
  const actual = await vi.importActual<typeof import("../api/client")>("../api/client");
  return { ...actual, ...api };
});

const CATEGORIES = [
  { code: "3_structure", label: "Estrutura", amount: null, source: null, actual_amount: null },
  { code: "7_elec_material", label: "Material elétrico", amount: null, source: null, actual_amount: null },
];

function preview(overrides: Partial<ActualCostDocumentPreview>): ActualCostDocumentPreview {
  return {
    file_name: "doc.pdf",
    reference: `sha256:${"a".repeat(64)}`,
    duplicate: false,
    status: "ok",
    messages: [],
    kind: "Fatura",
    document_date: "2026-11-06",
    document_number: "FT 1",
    supplier: "Fornecedor Sintético, Lda.",
    supplier_nif: "501000003",
    total: "258.30",
    vat: "48.30",
    net: "210.00",
    total_label: "IVA 23 % (base + IVA = total)",
    vat_excluded: false,
    suggested_category: "7_elec_material",
    ...overrides,
  };
}

beforeEach(() => {
  api.previewActualCostDocuments.mockReset();
  api.importActualCostDocuments.mockReset();
});

describe("Importar faturas (PDF)", () => {
  it("lê cada PDF, deixa rever (categoria, %) e regista só os escolhidos", async () => {
    api.previewActualCostDocuments
      .mockResolvedValueOnce([preview({ file_name: "fatura.pdf" })])
      .mockResolvedValueOnce([
        preview({ file_name: "orcamento.pdf", reference: `sha256:${"b".repeat(64)}`, status: "verificar", vat: "0.00", total: "1000.00", net: "1000.00", suggested_category: null, document_number: "ORC 9" }),
      ])
      .mockResolvedValueOnce([
        preview({ file_name: "digitalizado.pdf", reference: `sha256:${"c".repeat(64)}`, status: "sem_texto", total: null, vat: null, net: null, suggested_category: null }),
      ])
      .mockResolvedValueOnce([preview({ file_name: "repetido.pdf", duplicate: true, messages: ["Este documento já está registado nesta obra."] })]);
    const onImported = vi.fn();
    api.importActualCostDocuments.mockResolvedValue({ marker: true });
    render(<ActualCostDocumentsImport projectId="proj-1" categories={CATEGORIES} onImported={onImported} />);

    const files = ["fatura.pdf", "orcamento.pdf", "digitalizado.pdf", "repetido.pdf"].map(
      (name) => new File(["%PDF-1.4"], name, { type: "application/pdf" }),
    );
    fireEvent.change(screen.getByTestId("actual-cost-documents-input"), { target: { files } });
    const dialog = await screen.findByRole("dialog", { name: "Importar faturas e orçamentos" });
    await waitFor(() => expect(api.previewActualCostDocuments).toHaveBeenCalledTimes(4));
    expect(api.previewActualCostDocuments).toHaveBeenNthCalledWith(1, "proj-1", [files[0]]);

    const invoice = within(dialog).getByRole("listitem", { name: "fatura.pdf" });
    expect(within(invoice).getByLabelText("Categoria *")).toHaveValue("7_elec_material");
    expect(within(invoice).getByText("Conta para a obra: 210,00 €")).toBeInTheDocument();
    fireEvent.change(within(invoice).getByLabelText("% desta obra"), { target: { value: "50" } });
    expect(within(invoice).getByText("Conta para a obra: 105,00 €")).toBeInTheDocument();

    // O orçamento a verificar não tem categoria: o botão fica desligado até a escolher.
    const quote = within(dialog).getByRole("listitem", { name: "orcamento.pdf" });
    const register = screen.getByRole("button", { name: "Registar 2 documentos" });
    expect(register).toBeDisabled();
    expect(within(quote).getByText("Escolha a categoria.")).toBeInTheDocument();
    fireEvent.change(within(quote).getByLabelText("Categoria *"), { target: { value: "3_structure" } });

    // Digitalizado fica de fora por omissão; repetido não se pode escolher.
    expect(within(within(dialog).getByRole("listitem", { name: "digitalizado.pdf" })).getByRole("checkbox")).not.toBeChecked();
    expect(within(within(dialog).getByRole("listitem", { name: "repetido.pdf" })).getByRole("checkbox")).toBeDisabled();

    fireEvent.click(register);
    await waitFor(() => expect(api.importActualCostDocuments).toHaveBeenCalled());
    const [, items] = api.importActualCostDocuments.mock.calls[0];
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ file_name: "fatura.pdf", category: "7_elec_material", net: "210.00", vat: "48.30", total: "258.30", share_pct: "50", document_date: "2026-11-06", supplier_nif: "501000003" });
    expect(items[1]).toMatchObject({ file_name: "orcamento.pdf", category: "3_structure", net: "1000.00", share_pct: "100", document_number: "ORC 9" });
    await waitFor(() => expect(onImported).toHaveBeenCalledWith({ marker: true }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
