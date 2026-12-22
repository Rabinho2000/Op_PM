import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Link, MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { ToastProvider } from "../components/Toast";
import { StaticSessionProvider } from "../session/SessionContext";
import { makeMe, makeProject } from "../test/fixtures";
import { renderWithProviders } from "../test/render";
import ProjectDetail from "./ProjectDetail";

const api = vi.hoisted(() => ({
  getProject: vi.fn(),
  updateProject: vi.fn(),
  getProjectHistory: vi.fn(),
  listTasks: vi.fn(),
  listPeople: vi.fn(),
  setProjectPaymentState: vi.fn(),
  getProjectCosts: vi.fn(),
  updateProjectCosts: vi.fn(),
  previewFinancialExcel: vi.fn(),
  createActualCost: vi.fn(),
  deleteActualCost: vi.fn(),
  importFinancialExcel: vi.fn(),
}));

vi.mock("../api/client", async () => {
  const actual = await vi.importActual<typeof import("../api/client")>("../api/client");
  return { ...actual, ...api };
});

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
  api.getProject.mockResolvedValue(makeProject());
  api.updateProject.mockResolvedValue(makeProject());
  api.getProjectHistory.mockResolvedValue([]);
  api.listTasks.mockResolvedValue([]);
  api.listPeople.mockResolvedValue([]);
  api.setProjectPaymentState.mockResolvedValue({
    milestone: "adjudicacao",
    label: "Adjudicação",
    invoiced: true,
    invoiced_at: "2026-11-09T12:00:00Z",
    invoiced_by: "Financeiro Sintético",
    received: false,
    marked_at: null,
    marked_by: null,
  });
});

function CurrentLocation() {
  const location = useLocation();
  return (
    <output data-testid="current-location" data-state={JSON.stringify(location.state)}>
      {`${location.pathname}${location.search}${location.hash}`}
    </output>
  );
}

function FilteredProjectsPage() {
  const { pathname, search, hash } = useLocation();
  return (
    <>
      <p>Lista filtrada</p>
      <Link
        to="/projects/proj-1?context=detail#project"
        state={{ from: { pathname, search, hash } }}
      >
        Abrir projeto
      </Link>
    </>
  );
}

function GoBackOneEntry() {
  const navigate = useNavigate();
  return <button type="button" onClick={() => navigate(-1)}>Voltar no histórico</button>;
}

describe("Detalhe do projeto — cabeçalho e navegação externa", () => {
  it("edita a data de ligação num campo de data quando o campo é editável", async () => {
    api.getProject.mockResolvedValue(makeProject({ editable_fields: ["upac_connection_date_raw"] }));
    renderWithProviders(<ProjectDetail />, {
      me: makeMe({ permissions: ["project.view_all"] }),
      route: "/projects/proj-1",
      path: "/projects/:projectId",
    });
    await screen.findByRole("heading", { level: 1, name: makeProject().name });
    fireEvent.click(screen.getByRole("button", { name: "Editar projeto" }));
    const dateInput = await screen.findByLabelText("Data de ligação");
    expect(dateInput).toHaveAttribute("type", "date");
  });

  it("guarda o ID da tarefa ClickUp por PATCH quando o campo é editável", async () => {
    api.getProject.mockResolvedValue(makeProject({ editable_fields: ["clickup_task_id"] }));
    api.updateProject.mockResolvedValue(makeProject({ clickup_task_id: "taskClick_01", editable_fields: ["clickup_task_id"] }));
    renderWithProviders(<ProjectDetail />, {
      me: makeMe({ permissions: ["project.view_all"] }),
      route: "/projects/proj-1",
      path: "/projects/:projectId",
    });
    await screen.findByRole("heading", { level: 1, name: makeProject().name });
    fireEvent.click(screen.getByRole("button", { name: "Editar projeto" }));
    fireEvent.change(await screen.findByLabelText("ID da tarefa ClickUp"), { target: { value: "taskClick_01" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar alterações" }));

    await waitFor(() => expect(api.updateProject).toHaveBeenCalledWith("proj-1", { clickup_task_id: "taskClick_01" }));
  });

  it("junta no cabeçalho a identificação, as etapas, o progresso, as ações e a fotografia", async () => {
    api.getProject.mockResolvedValue(makeProject({
      has_project_photo: true,
      can_edit_project_photo: true,
      can_delete: true,
      editable_fields: ["name"],
    }));
    const { container } = renderWithProviders(<ProjectDetail />, {
      me: makeMe({ permissions: ["project.view_all"] }),
      route: "/projects/proj-1",
      path: "/projects/:projectId",
    });
    await screen.findByRole("heading", { level: 1, name: makeProject().name });

    const header = container.querySelector(".project-primary-photo") as HTMLElement;
    expect(within(header).getByRole("heading", { level: 1, name: makeProject().name })).toBeInTheDocument();
    expect(within(header).getByText("Cliente: Cliente Sintético")).toBeInTheDocument();
    expect(within(header).getByLabelText("Checklist padrão")).toBeInTheDocument();
    expect(within(header).getByText("Progresso do workflow")).toBeInTheDocument();
    expect(within(header).getByRole("button", { name: "Editar projeto" })).toBeInTheDocument();
    expect(within(header).getByRole("button", { name: "Apagar projeto" })).toBeInTheDocument();
    // As ações da fotografia ficam dentro da imagem.
    const media = container.querySelector(".project-primary-photo__media") as HTMLElement;
    expect(within(media).getByRole("button", { name: "Substituir fotografia" })).toBeInTheDocument();
    expect(container.querySelector(".project-detail-page__workflow")).not.toBeInTheDocument();
  });
  it("mantém o cabeçalho do projeto e abre a secção indicada pelo deep link", async () => {
    const project = makeProject();
    const { container } = renderWithProviders(<ProjectDetail />, {
      me: makeMe({ permissions: ["project.view_all"] }),
      route: "/projects/proj-1?tab=cliente",
      path: "/projects/:projectId",
    });

    await screen.findByRole("heading", { level: 1, name: project.name });

    const page = container.querySelector(".project-detail-page");
    expect(page).toBeInTheDocument();
    expect(within(page as HTMLElement).getByText("Cliente: Cliente Sintético")).toBeInTheDocument();
    expect(within(page as HTMLElement).getByRole("link", { name: /projetos/i })).toHaveAttribute("href", "/projects");

    const tabs = within(page as HTMLElement).getByRole("tablist", { name: "Secções do projeto" });
    await waitFor(() => expect(within(tabs).getByRole("tab", { name: "Cliente" })).toHaveAttribute("aria-selected", "true"));
    expect(within(tabs).getAllByRole("tab")).toHaveLength(8);
    expect(within(page as HTMLElement).getByRole("tabpanel")).toHaveAttribute("aria-labelledby", "tab-cliente");
  });

  it("grava a tab escolhida no URL e o link Projetos restaura a lista filtrada", async () => {
    const origin = "/projects?search=Fotos+Pendentes&status=em_curso&sort_direction=desc#results";
    renderWithProviders(
      <>
        <Routes>
          <Route path="/projects" element={<FilteredProjectsPage />} />
          <Route path="/projects/:projectId" element={<ProjectDetail />} />
        </Routes>
        <CurrentLocation />
      </>,
      { me: makeMe({ permissions: ["project.view_all"] }), route: origin },
    );

    fireEvent.click(await screen.findByRole("link", { name: "Abrir projeto" }));
    await screen.findByRole("heading", { level: 1, name: makeProject().name });
    fireEvent.click(screen.getByRole("tab", { name: "Cliente" }));

    await waitFor(() =>
      expect(screen.getByTestId("current-location")).toHaveTextContent(
        "/projects/proj-1?context=detail&tab=cliente#project"
      )
    );
    expect(screen.getByRole("link", { name: /projetos/i })).toHaveAttribute("href", origin);

    fireEvent.click(screen.getByRole("link", { name: /projetos/i }));
    await waitFor(() => expect(screen.getByTestId("current-location")).toHaveTextContent(origin));
    expect(screen.getByText("Lista filtrada")).toBeInTheDocument();
  });

  it("mantém a tab escolhida ao abrir novamente o URL, como num refresh", async () => {
    const firstMount = renderWithProviders(
      <>
        <ProjectDetail />
        <CurrentLocation />
      </>,
      {
        me: makeMe({ permissions: ["project.view_all"] }),
        route: "/projects/proj-1?filter=ativos",
        path: "/projects/:projectId",
      }
    );
    await screen.findByRole("heading", { level: 1, name: makeProject().name });
    fireEvent.click(screen.getByRole("tab", { name: "Cliente" }));
    await waitFor(() =>
      expect(screen.getByTestId("current-location")).toHaveTextContent("/projects/proj-1?filter=ativos&tab=cliente")
    );
    const reloadUrl = screen.getByTestId("current-location").textContent as string;
    firstMount.unmount();

    renderWithProviders(<ProjectDetail />, {
      me: makeMe({ permissions: ["project.view_all"] }),
      route: reloadUrl,
      path: "/projects/:projectId",
    });
    await screen.findByRole("heading", { level: 1, name: makeProject().name });
    await waitFor(() => expect(screen.getByRole("tab", { name: "Cliente" })).toHaveAttribute("aria-selected", "true"));
  });

  it("substitui o histórico ao trocar de tab em vez de criar uma entrada por tab", async () => {
    const origin = { pathname: "/projects", search: "?search=Fotos+Pendentes", hash: "#results" };
    render(
      <MemoryRouter
        initialEntries={[
          { ...origin },
          { pathname: "/projects/proj-1", search: "?source=lista", hash: "#detalhe", state: { from: origin } },
        ]}
        initialIndex={1}
      >
        <StaticSessionProvider me={makeMe({ permissions: ["project.view_all"] })}>
          <ToastProvider>
            <Routes>
              <Route path="/projects" element={<p>Lista filtrada anterior</p>} />
              <Route path="/projects/:projectId" element={<ProjectDetail />} />
            </Routes>
            <CurrentLocation />
            <GoBackOneEntry />
          </ToastProvider>
        </StaticSessionProvider>
      </MemoryRouter>
    );

    await screen.findByRole("heading", { level: 1, name: makeProject().name });
    fireEvent.click(screen.getByRole("tab", { name: "Cliente" }));
    await waitFor(() =>
      expect(screen.getByTestId("current-location")).toHaveTextContent(
        "/projects/proj-1?source=lista&tab=cliente#detalhe"
      )
    );
    expect(screen.getByTestId("current-location")).toHaveAttribute("data-state", JSON.stringify({ from: origin }));

    fireEvent.click(screen.getByRole("button", { name: "Voltar no histórico" }));
    expect(await screen.findByText("Lista filtrada anterior")).toBeInTheDocument();
    expect(screen.getByTestId("current-location")).toHaveTextContent("/projects?search=Fotos+Pendentes#results");
  });

  it("mostra Pagamentos com os círculos de fatura emitida e recebida", async () => {
    api.getProject.mockResolvedValue(makeProject({
      payments: { adjudicacao: true, entrada_obra: false, fim_obra: false, certificado_final: false },
      payment_invoices: { adjudicacao: true, entrada_obra: true, fim_obra: false, certificado_final: false },
      can_edit_payments: true,
    }));
    const editor = renderWithProviders(<ProjectDetail />, {
      me: makeMe({ permissions: ["project.view_all", "payment.view", "payment.edit"] }),
      route: "/projects/proj-1",
      path: "/projects/:projectId",
    });
    expect(await screen.findByRole("button", { name: "Adjudicação: pagamento recebido" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Entrada de Obra: fatura emitida" })).toBeInTheDocument();
    const fimObra = screen.getByRole("button", { name: "Fim de Obra: fatura por emitir" });
    fireEvent.click(fimObra);
    expect(await screen.findByRole("button", { name: "Fim de Obra: fatura emitida" })).toBeInTheDocument();
    expect(api.setProjectPaymentState).toHaveBeenCalledWith("proj-1", "fim_obra", { invoiced: true });
    editor.unmount();

    api.getProject.mockResolvedValue(makeProject({
      payments: { adjudicacao: true, entrada_obra: false, fim_obra: false, certificado_final: false },
      payment_invoices: { adjudicacao: true, entrada_obra: false, fim_obra: false, certificado_final: false },
      can_edit_payments: false,
    }));
    renderWithProviders(<ProjectDetail />, {
      me: makeMe({ permissions: ["project.view_all", "payment.view"] }),
      route: "/projects/proj-1",
      path: "/projects/:projectId",
    });
    expect(await screen.findByRole("img", { name: "Adjudicação: pagamento recebido" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Adjudicação:/ })).not.toBeInTheDocument();
  });

  it("esconde Pagamentos sem payment.view", async () => {
    api.getProject.mockResolvedValue(makeProject({ payments: null, can_edit_payments: false }));
    renderWithProviders(<ProjectDetail />, {
      me: makeMe({ permissions: ["project.view_all"] }),
      route: "/projects/proj-1",
      path: "/projects/:projectId",
    });
    await screen.findByRole("heading", { level: 1, name: makeProject().name });
    expect(screen.queryByRole("heading", { name: "Pagamentos" })).not.toBeInTheDocument();
  });

  it("repõe o círculo e mostra o erro se o servidor recusar", async () => {
    api.getProject.mockResolvedValue(makeProject({
      payments: { adjudicacao: false, entrada_obra: false, fim_obra: false, certificado_final: false },
      payment_invoices: { adjudicacao: false, entrada_obra: false, fim_obra: false, certificado_final: false },
      can_edit_payments: true,
    }));
    api.setProjectPaymentState.mockRejectedValue(new Error("Falha sintética de gravação"));
    renderWithProviders(<ProjectDetail />, {
      me: makeMe({ permissions: ["project.view_all", "payment.view", "payment.edit"] }),
      route: "/projects/proj-1",
      path: "/projects/:projectId",
    });

    fireEvent.click(await screen.findByRole("button", { name: "Adjudicação: fatura por emitir" }));
    expect(await screen.findByText("Falha sintética de gravação")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Adjudicação: fatura por emitir" })).toBeInTheDocument();
    expect(api.setProjectPaymentState).toHaveBeenCalledWith("proj-1", "adjudicacao", { invoiced: true });
  });

  const COSTS = {
    currency: "EUR",
    categories: [
      { code: "1_solar_panels", label: "Painéis solares", amount: "10000.00", source: "manual", actual_amount: "8000.00" },
      { code: "2_inverters", label: "Inversores", amount: null, source: null, actual_amount: null },
      { code: "4_labor", label: "Mão de obra", amount: "2500.00", source: "manual", actual_amount: null },
    ],
    expected_cost_total: "12500.00",
    sale_price: "20000.00",
    sale_price_source: "manual",
    expected_margin: "7500.00",
    expected_margin_pct: "37.5",
    updated_at: "2026-11-30T10:00:00Z",
    updated_by: "Chefe Sintético",
    can_edit: true,
    can_edit_actual: true,
    actual_costs: [
      {
        id: "ac-1",
        category: "1_solar_panels",
        category_label: "Painéis solares",
        amount: "8000.00",
        document_date: "2026-11-20",
        supplier: "Fornecedor Sintético A",
        document_number: "PF 2026/1",
        description: "Módulos",
        source: "manual",
        created_by: "Financeiro Sintético",
        created_at: "2026-11-20T10:00:00Z",
        updated_at: "2026-11-20T10:00:00Z",
      },
    ],
    actual_cost_total: "8000.00",
  };

  it("mostra custo esperado e preço de venda no topo e o separador Custos com cost.view", async () => {
    api.getProjectCosts.mockResolvedValue(COSTS);
    api.updateProjectCosts.mockResolvedValue({ ...COSTS, sale_price: "21000.50", expected_margin: "8500.50", expected_margin_pct: "40.5" });
    renderWithProviders(<ProjectDetail />, {
      me: makeMe({ permissions: ["project.view_all", "cost.view", "cost.edit_estimate"] }),
      route: "/projects/proj-1?tab=custos",
      path: "/projects/:projectId",
    });
    expect(await screen.findByTestId("header-expected-cost")).toHaveTextContent("12 500,00");
    expect(screen.getByTestId("header-sale-price")).toHaveTextContent("20 000,00");
    expect(await screen.findByRole("heading", { name: "Custos do projeto" })).toBeInTheDocument();
    expect(screen.getByRole("rowheader", { name: /Painéis solares/ })).toBeInTheDocument();
    // Painéis: 8000 de 10 000 → 80 % gasto, 2000 abaixo do esperado.
    expect(screen.getAllByText("80 %").length).toBeGreaterThan(0);
    expect(screen.getByText("-2 000,00 €")).toBeInTheDocument();
    expect(screen.getByTestId("header-actual-cost")).toHaveTextContent("8 000,00");
    expect(screen.getByRole("rowheader", { name: "Total" })).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "PF 2026/1" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Editar à mão" }));
    fireEvent.change(screen.getByLabelText(/Preço de venda ao cliente/), { target: { value: "21 000,5" } });
    fireEvent.change(screen.getByLabelText("Custo esperado: Mão de obra"), { target: { value: "abc" } });
    expect(screen.getByRole("button", { name: "Guardar" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Custo esperado: Mão de obra"), { target: { value: "2.500,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
    await waitFor(() => expect(api.updateProjectCosts).toHaveBeenCalledWith("proj-1", { sale_price: "21000.50" }));
    expect(await screen.findByTestId("header-sale-price")).toHaveTextContent("21 000,50");
  });

  it("importa o Excel do Financial depois de mostrar o que muda", async () => {
    api.getProjectCosts.mockResolvedValue(COSTS);
    api.previewFinancialExcel.mockResolvedValue({
      file_name: "Financial_Automatic_as sold.xlsm",
      client_name: "Cliente Sintético",
      categories: [
        { code: "1_solar_panels", label: "Painéis solares", amount: "11000.00", current: "10000.00" },
        { code: "2_inverters", label: "Inversores", amount: null, current: null },
        { code: "4_labor", label: "Mão de obra", amount: "2500.00", current: "2500.00" },
      ],
      expected_cost_total: "13500.00",
      file_total: "13500.00",
      sale_price: "21000.00",
      current_sale_price: "20000.00",
      warnings: ["Categorias sem valor no Excel (ficam como estão): 2_inverters."],
    });
    api.importFinancialExcel.mockResolvedValue({
      ...COSTS,
      categories: COSTS.categories.map((c) => (c.code === "1_solar_panels" ? { ...c, amount: "11000.00", source: "financial" } : c)),
      expected_cost_total: "13500.00",
      sale_price: "21000.00",
      sale_price_source: "financial",
    });
    renderWithProviders(<ProjectDetail />, {
      me: makeMe({ permissions: ["project.view_all", "cost.view", "cost.edit_real"] }),
      route: "/projects/proj-1?tab=custos",
      path: "/projects/:projectId",
    });
    await screen.findByRole("heading", { name: "Custos do projeto" });
    const file = new File(["x"], "Financial_Automatic_as sold.xlsm");
    fireEvent.change(screen.getByTestId("financial-excel-input"), { target: { files: [file] } });
    const dialog = await screen.findByRole("dialog", { name: "Importar Excel do Financial" });
    expect(await within(dialog).findByText("Cliente Sintético")).toBeInTheDocument();
    expect(within(dialog).getByText(/2_inverters\./)).toBeInTheDocument();
    expect(within(dialog).getByText("2 valores mudam.", { exact: false })).toBeInTheDocument();
    expect(api.importFinancialExcel).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Importar valores" }));
    await waitFor(() => expect(api.importFinancialExcel).toHaveBeenCalledWith("proj-1", file));
    expect(await screen.findByTestId("header-sale-price")).toHaveTextContent("21 000,00");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByText("à mão")).toBeInTheDocument();
  });

  it("adiciona e apaga custos reais (PM: só os reais, não o esperado)", async () => {
    api.getProjectCosts.mockResolvedValue({ ...COSTS, can_edit: false, actual_costs: [], actual_cost_total: null });
    api.createActualCost.mockResolvedValue(COSTS);
    api.deleteActualCost.mockResolvedValue({ ...COSTS, actual_costs: [], actual_cost_total: null });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    renderWithProviders(<ProjectDetail />, {
      me: makeMe({ permissions: ["project.view_all", "cost.view", "cost.edit_real"] }),
      route: "/projects/proj-1?tab=custos",
      path: "/projects/:projectId",
    });
    expect(await screen.findByText("Ainda sem custos reais")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Editar à mão" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Adicionar custo real" }));
    const dialog = await screen.findByRole("dialog", { name: "Adicionar custo real" });
    const save = within(dialog).getByRole("button", { name: "Guardar" });
    expect(save).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText("Categoria *"), { target: { value: "1_solar_panels" } });
    fireEvent.change(within(dialog).getByLabelText(/Valor sem IVA/), { target: { value: "0" } });
    expect(save).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText(/Valor sem IVA/), { target: { value: "8.000,00" } });
    fireEvent.change(within(dialog).getByLabelText("Fornecedor"), { target: { value: "Fornecedor Sintético A" } });
    fireEvent.change(within(dialog).getByLabelText("Nº da fatura / proforma"), { target: { value: "PF 2026/1" } });
    fireEvent.change(within(dialog).getByLabelText("Data do documento"), { target: { value: "2026-11-20" } });
    fireEvent.click(save);
    await waitFor(() =>
      expect(api.createActualCost).toHaveBeenCalledWith("proj-1", {
        category: "1_solar_panels",
        amount: "8000.00",
        document_date: "2026-11-20",
        supplier: "Fornecedor Sintético A",
        document_number: "PF 2026/1",
        description: "",
      }),
    );
    expect(await screen.findByRole("cell", { name: "PF 2026/1" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Apagar custo real PF 2026/1" }));
    await waitFor(() => expect(api.deleteActualCost).toHaveBeenCalledWith("proj-1", "ac-1"));
    expect(await screen.findByText("Ainda sem custos reais")).toBeInTheDocument();
    confirm.mockRestore();
  });

  it("esconde custos sem cost.view", async () => {
    renderWithProviders(<ProjectDetail />, {
      me: makeMe({ permissions: ["project.view_all"] }),
      route: "/projects/proj-1?tab=custos",
      path: "/projects/:projectId",
    });
    await screen.findByRole("heading", { level: 1, name: makeProject().name });
    expect(screen.queryByRole("tab", { name: "Custos" })).not.toBeInTheDocument();
    expect(screen.queryByTestId("header-expected-cost")).not.toBeInTheDocument();
    expect(api.getProjectCosts).not.toHaveBeenCalled();
  });
});
