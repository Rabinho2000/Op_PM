// Separador "Inventário" do detalhe do projeto (fase 1 da revisão de
// usabilidade): lista de material com estado em linguagem simples, ações por
// linha, "Marcar como instalado" num só passo, adicionar material com
// pesquisa, aviso de falta com "Pedir material" e histórico em frases.
// O servidor continua a validar tudo (stock, reservas, permissões).
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { ApiError } from "../api/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { InventoryItem, InventoryMovement, ProjectInventorySummary, ProjectMaterialRequirement } from "../api/client";
import { makeMe, makeProject, makeTask } from "../test/fixtures";
import { renderWithProviders } from "../test/render";
import ProjectDetail from "./ProjectDetail";
import type { Perm } from "../generated/permissions";

const api = vi.hoisted(() => ({
  getProject: vi.fn(),
  getProjectHistory: vi.fn(),
  listTasks: vi.fn(),
  listPeople: vi.fn(),
  getProjectInventory: vi.fn(),
  listInventoryItems: vi.fn(),
  installProjectMaterial: vi.fn(),
  reserveProjectMaterial: vi.fn(),
  deliverProjectMaterial: vi.fn(),
  collectProjectMaterial: vi.fn(),
  releaseProjectMaterial: vi.fn(),
  reverseProjectMovement: vi.fn(),
  createMaterialRequirement: vi.fn(),
  updateMaterialRequirement: vi.fn(),
  deleteMaterialRequirement: vi.fn(),
  createMaterialRequest: vi.fn(),
}));

vi.mock("../api/client", async () => {
  const actual = await vi.importActual<typeof import("../api/client")>("../api/client");
  return { ...actual, ...api };
});

const PANEL = {
  id: "item-1",
  sku: "PAINEL-450",
  name: "Painel 450 W",
  unit: "un",
  category: "Painéis",
  min_stock: "0",
  preferred_supplier_id: null,
  lead_time_days: null,
  is_active: true,
  physical_stock: "100",
  available_stock: "90",
  total_reserved: "10",
  below_min_stock: false,
} as InventoryItem;

const BREAKER = { ...PANEL, id: "item-2", sku: "DISJ-16", name: "Disjuntor DC 16A", available_stock: "2" } as InventoryItem;
const OLD = { ...PANEL, id: "item-3", sku: "OLD-1", name: "Artigo antigo", is_active: false } as InventoryItem;

function requirement(overrides: Partial<ProjectMaterialRequirement> = {}): ProjectMaterialRequirement {
  return {
    id: "req-1",
    project_id: "proj-1",
    item_id: "item-1",
    quantity_required: "20",
    notes: "",
    source: "ui",
    created_by_person_id: null,
    created_at: "2026-11-01T10:00:00Z",
    updated_at: "2026-11-01T10:00:00Z",
    item_name: "Painel 450 W",
    item_unit: "un",
    reserved: "0",
    consumed: "0",
    missing: "20",
    available_stock_sufficient: true,
    ...overrides,
  };
}

function summary(overrides: Partial<ProjectInventorySummary> = {}): ProjectInventorySummary {
  return { project_id: "proj-1", requirements: [], reservations: [], on_site: [], ...overrides };
}

function movement(overrides: Partial<InventoryMovement> = {}): InventoryMovement {
  return {
    id: "movement-1",
    item_id: "item-1",
    movement_type: "reserva",
    quantity: "3.000",
    project_id: "proj-1",
    location_id: null,
    destination_location_id: null,
    unit_cost: null,
    reference: "",
    idempotency_key: null,
    reversal_of_movement_id: null,
    created_by_person_id: null,
    created_at: "2026-10-14T10:00:00Z",
    item_name: "Painel 450 W",
    project_name: "Instalação Sintética Um",
    ...overrides,
  } as InventoryMovement;
}

const PM: Perm[] = [
  "project.view_all",
  "inventory.view",
  "inventory.allocate_project",
  "inventory.consume_project",
  "inventory.release_project",
  "inventory.deliver_project",
  "inventory.collect_project",
  "inventory.reverse_project",
  "inventory.manage_requirements",
  "material_request.create",
];

async function openInventoryTab(permissions: Perm[] = PM) {
  renderWithProviders(<ProjectDetail />, {
    me: makeMe({ permissions }),
    route: "/projects/proj-1",
    path: "/projects/:projectId",
  });
  await screen.findByRole("heading", { level: 1, name: makeProject().name });
  fireEvent.click(screen.getByRole("tab", { name: /inventário/i }));
}

beforeEach(() => {
  localStorage.removeItem("op_pm_inventory_owner");
  Object.values(api).forEach((fn) => fn.mockReset());
  api.getProject.mockResolvedValue(makeProject());
  api.getProjectHistory.mockResolvedValue([]);
  api.listTasks.mockResolvedValue([makeTask()]);
  api.listPeople.mockResolvedValue([]);
  api.listInventoryItems.mockResolvedValue([PANEL, BREAKER, OLD]);
  api.getProjectInventory.mockResolvedValue(summary());
});

describe("Inventário do projeto — lista de material", () => {
  it("mostra cada material com o estado em linguagem simples", async () => {
    api.getProjectInventory.mockResolvedValue(
      summary({
        requirements: [
          requirement({ reserved: "5", consumed: "15", missing: "0" }),
          requirement({ id: "req-2", item_id: "item-2", item_name: "Disjuntor DC 16A", quantity_required: "10", missing: "10", available_stock_sufficient: false }),
        ],
        on_site: [{ item_id: "item-1", item_name: "Painel 450 W", item_unit: "un", quantity: "5" }],
      })
    );
    await openInventoryTab();
    expect(await screen.findByText("Na obra")).toBeInTheDocument();
    expect(screen.getByText("Falta material")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Instalado em Painel 450 W" })).toHaveAttribute("aria-valuenow", "75");
    expect(screen.getByRole("tab", { name: /inventário/i })).toHaveTextContent("1");
  });

  it("mostra material na obra que não está na lista", async () => {
    api.getProjectInventory.mockResolvedValue(summary({ on_site: [{ item_id: "item-1", item_name: "Painel 450 W", item_unit: "un", quantity: "4" }] }));
    await openInventoryTab();
    expect(await screen.findByText("fora da lista")).toBeInTheDocument();
    expect(screen.getByText(/Na obra 4 un/)).toBeInTheDocument();
  });

  it("estado vazio convida a adicionar material", async () => {
    await openInventoryTab();
    expect(await screen.findByText("Ainda não há material na lista desta obra.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Adicionar material/ })).toBeInTheDocument();
  });

  it("marcar como instalado faz tudo num só passo", async () => {
    api.getProjectInventory.mockResolvedValue(summary({ requirements: [requirement({ reserved: "5", missing: "15" })] }));
    api.installProjectMaterial.mockResolvedValue(movement({ movement_type: "consumo" }));
    await openInventoryTab();
    fireEvent.click(await screen.findByRole("button", { name: "Marcar Painel 450 W como instalado" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/a app reserva-o primeiro/)).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Quantidade (un)")).toHaveValue(20);
    fireEvent.change(within(dialog).getByLabelText("Quantidade (un)"), { target: { value: "8" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Marcar instalado" }));
    await waitFor(() =>
      expect(api.installProjectMaterial).toHaveBeenCalledWith(
        "proj-1",
        expect.objectContaining({ item_id: "item-1", quantity: "8", owner: "solcor", idempotency_key: expect.any(String) })
      )
    );
    await waitFor(() => expect(api.getProjectInventory).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("reservar propõe o que falta, limitado ao livre no armazém, e mostra o erro do servidor", async () => {
    api.getProjectInventory.mockResolvedValue(
      summary({ requirements: [requirement({ item_id: "item-2", item_name: "Disjuntor DC 16A", quantity_required: "5", missing: "5", available_stock_sufficient: true })] })
    );
    api.reserveProjectMaterial.mockRejectedValue(new ApiError(400, "Stock disponível insuficiente para reservar."));
    await openInventoryTab();
    fireEvent.click(await screen.findByRole("button", { name: "Reservar Disjuntor DC 16A" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByLabelText("Quantidade (un)")).toHaveValue(2);
    fireEvent.click(within(dialog).getByRole("button", { name: "Reservar" }));
    expect(await within(dialog).findByText(/Stock disponível insuficiente/)).toBeInTheDocument();
  });

  it("as ações menos comuns ficam em 'Mais' e explicam o que fazem", async () => {
    api.getProjectInventory.mockResolvedValue(
      summary({
        requirements: [requirement({ reserved: "6", missing: "14" })],
        on_site: [{ item_id: "item-1", item_name: "Painel 450 W", item_unit: "un", quantity: "2" }],
      })
    );
    api.collectProjectMaterial.mockResolvedValue(movement({ movement_type: "recolha" }));
    await openInventoryTab();
    fireEvent.click(await screen.findByLabelText("Mais ações para Painel 450 W"));
    const menu = screen.getByRole("menu");
    expect(within(menu).getAllByRole("menuitem").map((b) => b.textContent)).toEqual([
      "Levar para a obra",
      "Cancelar reserva",
      "Recolher da obra",
      "Alterar quantidade necessária",
    ]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Recolher da obra" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/trazido de volta, sem ter sido instalado/)).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText("Quantidade (un)"), { target: { value: "3" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Registar recolha" }));
    expect(await within(dialog).findByText("No máximo 2 un.")).toBeInTheDocument();
    expect(api.collectProjectMaterial).not.toHaveBeenCalled();
  });

  it("sem permissões de movimento só se vê a lista", async () => {
    api.getProjectInventory.mockResolvedValue(summary({ requirements: [requirement()] }));
    await openInventoryTab(["project.view_all", "inventory.view"]);
    expect(await screen.findByText("Por reservar")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Marcar .* como instalado/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Reservar/ })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Mais ações/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Adicionar material/ })).not.toBeInTheDocument();
  });
});

describe("Inventário do projeto — montar a lista", () => {
  it("adiciona material pesquisando por nome ou referência (só artigos ativos)", async () => {
    api.createMaterialRequirement.mockResolvedValue(requirement());
    await openInventoryTab();
    fireEvent.click(await screen.findByRole("button", { name: /Adicionar material/ }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Material"), { target: { value: "disj" } });
    const results = within(dialog).getByRole("list", { name: "Resultados" });
    expect(within(results).getAllByRole("button")).toHaveLength(1);
    fireEvent.change(within(dialog).getByLabelText("Material"), { target: { value: "artigo antigo" } });
    expect(within(dialog).getByText("Nenhum artigo encontrado.")).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText("Material"), { target: { value: "painel-450" } });
    fireEvent.click(within(dialog).getByRole("button", { name: /Painel 450 W/ }));
    fireEvent.change(within(dialog).getByLabelText("Quantidade necessária (un)"), { target: { value: "24" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Adicionar" }));
    await waitFor(() =>
      expect(api.createMaterialRequirement).toHaveBeenCalledWith("proj-1", { item_id: "item-1", quantity_required: "24" }, "solcor")
    );
  });

  it("escolher um material que já está na lista altera a quantidade em vez de duplicar", async () => {
    api.getProjectInventory.mockResolvedValue(summary({ requirements: [requirement()] }));
    api.updateMaterialRequirement.mockResolvedValue(requirement({ quantity_required: "30" }));
    await openInventoryTab();
    fireEvent.click(await screen.findByRole("button", { name: /Adicionar material/ }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Material"), { target: { value: "painel" } });
    fireEvent.click(within(dialog).getByRole("button", { name: /Painel 450 W/ }));
    expect(within(dialog).getByText(/já está na lista/)).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Quantidade necessária (un)")).toHaveValue(20);
    fireEvent.change(within(dialog).getByLabelText("Quantidade necessária (un)"), { target: { value: "30" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Guardar quantidade" }));
    await waitFor(() => expect(api.updateMaterialRequirement).toHaveBeenCalledWith("proj-1", "req-1", { quantity_required: "30" }));
    expect(api.createMaterialRequirement).not.toHaveBeenCalled();
  });

  it("tira da lista material sem reservas, com confirmação", async () => {
    api.getProjectInventory.mockResolvedValue(summary({ requirements: [requirement()] }));
    api.deleteMaterialRequirement.mockResolvedValue(undefined);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    await openInventoryTab();
    fireEvent.click(await screen.findByLabelText("Mais ações para Painel 450 W"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Tirar da lista" }));
    await waitFor(() => expect(api.deleteMaterialRequirement).toHaveBeenCalledWith("proj-1", "req-1"));
    expect(confirm).toHaveBeenCalled();
    confirm.mockRestore();
  });
});

describe("Inventário do projeto — falta de material", () => {
  it("avisa o que falta e abre o pedido já preenchido", async () => {
    api.getProjectInventory.mockResolvedValue(
      summary({
        requirements: [requirement({ item_id: "item-2", item_name: "Disjuntor DC 16A", quantity_required: "10", missing: "10", available_stock_sufficient: false })],
      })
    );
    api.createMaterialRequest.mockResolvedValue({ id: "mr-1" });
    await openInventoryTab();
    expect(await screen.findByText("Falta 1 material no armazém")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Pedir material" }));
    const dialog = await screen.findByRole("dialog", { name: "Pedir material" });
    expect(within(dialog).getByLabelText("Projeto *")).toHaveValue("proj-1");
    expect(within(dialog).getByLabelText("Quantidade da linha 1")).toHaveValue(8);
    fireEvent.click(within(dialog).getByRole("button", { name: "Criar rascunho" }));
    await waitFor(() =>
      expect(api.createMaterialRequest).toHaveBeenCalledWith(
        expect.objectContaining({ project_id: "proj-1", supplier_id: null, lines: [{ item_id: "item-2", description: "", quantity: "8" }] })
      )
    );
  });
});

describe("Inventário do projeto — histórico", () => {
  it("escreve o histórico em frases, sem códigos internos", async () => {
    api.getProjectInventory.mockResolvedValue(
      summary({
        reservations: [
          movement({ id: "m1", movement_type: "liberta_reserva", quantity: "2" }),
          movement({ id: "m2", movement_type: "entrega", quantity: "4" }),
          movement({ id: "m3", movement_type: "consumo", quantity: "1", item_id: "item-3", item_name: "Artigo antigo" }),
        ],
      })
    );
    await openInventoryTab();
    expect(await screen.findByText("Cancelou a reserva de 2 un de Painel 450 W")).toBeInTheDocument();
    expect(screen.getByText("Levou para a obra 4 un de Painel 450 W")).toBeInTheDocument();
    expect(screen.getByText("Instalou 1 un de Artigo antigo")).toBeInTheDocument();
    expect(screen.queryByText(/liberta_reserva|entrega ·/)).not.toBeInTheDocument();
  });

  it("anula com motivo e não deixa anular duas vezes, mesmo se o refresh falhar", async () => {
    const original = movement({ id: "m1", movement_type: "entrega", quantity: "3" });
    api.getProjectInventory
      .mockResolvedValueOnce(summary({ reservations: [original] }))
      .mockRejectedValueOnce(new Error("refresh indisponível"));
    api.reverseProjectMovement.mockResolvedValue(movement({ id: "r1", reversal_of_movement_id: "m1" }));
    await openInventoryTab();
    fireEvent.click(await screen.findByRole("button", { name: "Anular: Levou para a obra 3 un de Painel 450 W" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Anular registo" }));
    expect(await within(dialog).findByText("Indique porque está a anular.")).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText("Motivo"), { target: { value: "Registado por engano" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Anular registo" }));
    await waitFor(() => expect(api.reverseProjectMovement).toHaveBeenCalledWith("proj-1", "m1", "Registado por engano"));
    expect(await screen.findByText(/Não foi possível atualizar os dados/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Anular: Levou/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Tentar novamente" })).toBeInTheDocument();
  });

  it("sem permissão de anulação não aparece o botão", async () => {
    api.getProjectInventory.mockResolvedValue(summary({ reservations: [movement()] }));
    await openInventoryTab(PM.filter((p) => p !== "inventory.reverse_project"));
    expect(await screen.findByText("Reservou 3 un de Painel 450 W")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Anular/ })).not.toBeInTheDocument();
  });
});

describe("Inventário do projeto — falhas de carregamento", () => {
  it("mostra erro e retry quando o refresh do inventário falha sem perder o projeto", async () => {
    api.getProjectInventory.mockRejectedValueOnce(new Error("timeout de inventário"));
    await openInventoryTab();
    expect(await screen.findByRole("alert")).toHaveTextContent("Não foi possível atualizar o inventário.");
    expect(screen.getByRole("heading", { level: 1, name: makeProject().name })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    await waitFor(() => expect(api.getProjectInventory).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText("Não foi possível atualizar o inventário.")).not.toBeInTheDocument());
  });
});
