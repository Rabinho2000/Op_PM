import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "../api/client";
import { makeProject } from "../test/fixtures";
import { renderWithProviders } from "../test/render";
import ProjectsClickupView from "./ProjectsClickupView";

const api = vi.hoisted(() => ({
  changeProjectStatus: vi.fn(),
  updateProject: vi.fn(),
  setProjectPaymentState: vi.fn(),
}));

vi.mock("../api/client", async () => {
  const actual = await vi.importActual<typeof import("../api/client")>("../api/client");
  return { ...actual, ...api };
});

const statuses = [
  { code: "preparacao", label: "Preparação" },
  { code: "construcao", label: "Construção" },
] as never;

const people = [
  { id: "person-ana", display_name: "Ana Sintética", is_active: true },
  { id: "person-rui", display_name: "Rui Sintético", is_active: true },
  { id: "person-old", display_name: "Velho Inativo", is_active: false },
];

const PAYMENTS = { adjudicacao: true, entrada_obra: false, fim_obra: false, certificado_final: false };
const INVOICES = { adjudicacao: true, entrada_obra: false, fim_obra: true, certificado_final: false };

function setup({
  collapsed = new Set<string>(),
  overrides = {},
}: { collapsed?: Set<string>; overrides?: Partial<Project> } = {}) {
  const onToggleGroup = vi.fn();
  const onProjectChanged = vi.fn();
  const alfa = makeProject({
    id: "p1",
    name: "Projeto Alfa",
    lifecycle_status: "preparacao",
    pm_person_id: "person-ana",
    pm_display_name: "Ana Sintética",
    power_kwp: 40.71,
    payments: PAYMENTS,
    payment_invoices: INVOICES,
    ...overrides,
  });
  const groups = [
    {
      key: "preparacao",
      label: "Preparação",
      status: "preparacao",
      projects: [
        alfa,
        makeProject({ id: "p2", name: "Projeto Beta", pm_display_name: null, has_pm: false, has_email: false, has_contact: false }),
      ],
    },
    { key: "construcao", label: "Construção", status: "construcao", projects: [makeProject({ id: "p3", name: "Projeto Gama" })] },
  ];
  renderWithProviders(
    <ProjectsClickupView
      groups={groups}
      columns={["project", "pm", "lifecycle", "payments", "power_kwp", "warnings"]}
      statuses={statuses}
      collapsedGroups={collapsed}
      onToggleGroup={onToggleGroup}
      origin={{ pathname: "/projects", search: "", hash: "" }}
      today="2026-11-27"
      people={people}
      onProjectChanged={onProjectChanged}
      renderFallback={() => "fallback"}
    />,
  );
  return { onToggleGroup, onProjectChanged, alfa };
}

beforeEach(() => {
  api.changeProjectStatus.mockReset();
  api.updateProject.mockReset();
  api.setProjectPaymentState.mockReset();
});

describe("ProjectsClickupView", () => {
  it("mostra grupos por estado, sem repetir a coluna Estado", () => {
    setup();
    expect(screen.getByRole("button", { name: "Recolher grupo Preparação (2)" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("link", { name: "Projeto Alfa" })).toHaveAttribute("href", "/projects/p1");
    expect(screen.queryByRole("columnheader", { name: "Estado" })).not.toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Potência" })).toBeInTheDocument();
  });

  it("sem permissões, mostra só leitura: avatar, círculo e pagamentos", () => {
    setup({ overrides: { can_change_status: false, editable_fields: [], can_edit_payments: false } });
    expect(screen.getByRole("img", { name: "PM: Ana Sintética" })).toHaveTextContent("AS");
    expect(screen.queryByRole("button", { name: /Alterar estado de Projeto Alfa/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Alterar PM de Projeto Alfa/ })).not.toBeInTheDocument();
    const alfaRow = within(screen.getByRole("link", { name: "Projeto Alfa" }).closest("tr") as HTMLElement);
    expect(alfaRow.getByRole("img", { name: "Adjudicação: pagamento recebido" })).toBeInTheDocument();
    expect(alfaRow.getByRole("img", { name: "Fim de Obra: fatura emitida" })).toBeInTheDocument();
    expect(alfaRow.getByRole("img", { name: "Entrada de Obra: fatura por emitir" })).toBeInTheDocument();
    expect(screen.getByText("+1")).toHaveAttribute("title", "sem contacto");
  });

  it("recolhe grupos e delega o clique", () => {
    const { onToggleGroup } = setup({ collapsed: new Set(["construcao"]) });
    expect(screen.queryByRole("link", { name: "Projeto Gama" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Expandir grupo Construção (1)" }));
    expect(onToggleGroup).toHaveBeenCalledWith("construcao");
  });

  it("muda o estado a partir do círculo do projeto", async () => {
    const { onProjectChanged, alfa } = setup({ overrides: { can_change_status: true } });
    const changed = { ...alfa, lifecycle_status: "construcao" };
    api.changeProjectStatus.mockResolvedValue({ project: changed, warning: null });

    fireEvent.click(screen.getByRole("button", { name: "Alterar estado de Projeto Alfa (atual: Preparação)" }));
    expect(screen.getByRole("radio", { name: "Preparação" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("radio", { name: "Construção" }));

    await waitFor(() => expect(onProjectChanged).toHaveBeenCalledWith(changed));
    expect(api.changeProjectStatus).toHaveBeenCalledWith("p1", "construcao");
    expect(screen.queryByRole("dialog", { name: "Estado de Projeto Alfa" })).not.toBeInTheDocument();
  });

  it("escolhe um novo PM a partir do avatar, com pesquisa e sem inativos", async () => {
    const { onProjectChanged, alfa } = setup({ overrides: { editable_fields: ["pm_person_id"] } });
    const changed = { ...alfa, pm_person_id: "person-rui", pm_display_name: "Rui Sintético" };
    api.updateProject.mockResolvedValue(changed);

    fireEvent.click(screen.getByRole("button", { name: "Alterar PM de Projeto Alfa (atual: Ana Sintética)" }));
    expect(screen.queryByRole("radio", { name: /Velho Inativo/ })).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole("searchbox", { name: "Procurar PM" }), { target: { value: "rui" } });
    expect(screen.queryByRole("radio", { name: /Ana Sintética/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: /Rui Sintético/ }));

    await waitFor(() => expect(onProjectChanged).toHaveBeenCalledWith(changed));
    expect(api.updateProject).toHaveBeenCalledWith("p1", { pm_person_id: "person-rui" });
  });

  it("percorre por emitir → emitida → recebido → por emitir com cliques", async () => {
    const { onProjectChanged, alfa } = setup({ overrides: { can_edit_payments: true } });
    const saved = (invoiced: boolean, received: boolean) => ({ milestone: "x", invoiced, received });

    api.setProjectPaymentState.mockResolvedValueOnce(saved(true, false));
    fireEvent.click(screen.getByRole("button", { name: "Entrada de Obra: fatura por emitir" }));
    expect(api.setProjectPaymentState).toHaveBeenLastCalledWith("p1", "entrada_obra", { invoiced: true });
    await waitFor(() =>
      expect(onProjectChanged).toHaveBeenLastCalledWith({
        ...alfa,
        payments: PAYMENTS,
        payment_invoices: { ...INVOICES, entrada_obra: true },
      }),
    );

    api.setProjectPaymentState.mockResolvedValueOnce(saved(true, true));
    fireEvent.click(screen.getByRole("button", { name: "Fim de Obra: fatura emitida" }));
    await waitFor(() => expect(api.setProjectPaymentState).toHaveBeenLastCalledWith("p1", "fim_obra", { received: true }));

    await waitFor(() => expect(screen.getByRole("button", { name: "Adjudicação: pagamento recebido" })).toBeEnabled());
    api.setProjectPaymentState.mockResolvedValueOnce(saved(false, false));
    fireEvent.click(screen.getByRole("button", { name: "Adjudicação: pagamento recebido" }));
    await waitFor(() => expect(api.setProjectPaymentState).toHaveBeenLastCalledWith("p1", "adjudicacao", { invoiced: false }));
  });

  it("repõe o estado do pagamento se o servidor recusar", async () => {
    const { onProjectChanged, alfa } = setup({ overrides: { can_edit_payments: true } });
    api.setProjectPaymentState.mockRejectedValue(new Error("recusado"));

    fireEvent.click(screen.getByRole("button", { name: "Entrada de Obra: fatura por emitir" }));

    expect(onProjectChanged).toHaveBeenNthCalledWith(1, {
      ...alfa,
      payments: PAYMENTS,
      payment_invoices: { ...INVOICES, entrada_obra: true },
    });
    await waitFor(() =>
      expect(onProjectChanged).toHaveBeenNthCalledWith(2, { ...alfa, payments: PAYMENTS, payment_invoices: INVOICES }),
    );
  });
});
