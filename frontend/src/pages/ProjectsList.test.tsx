import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Link, Route, Routes, useLocation } from "react-router-dom";
import { makeMe, makeProject } from "../test/fixtures";
import { ApiError } from "../api/client";
import type { ProjectListConfig } from "../api/projectListViews";
import { renderWithProviders } from "../test/render";
import ProjectDetail from "./ProjectDetail";
import ProjectsList, { toApiFilters } from "./ProjectsList";

const {
  listProjects,
  listPeople,
  listEligibleProjectManagers,
  getLifecycleStatuses,
  changeProjectStatus,
  deleteProject,
  getProject,
  getProjectHistory,
  listTasks,
  checkProjectName,
  createProject,
} = vi.hoisted(() => ({
  listProjects: vi.fn(),
  listPeople: vi.fn(),
  listEligibleProjectManagers: vi.fn(),
  getLifecycleStatuses: vi.fn(),
  changeProjectStatus: vi.fn(),
  deleteProject: vi.fn(),
  getProject: vi.fn(),
  getProjectHistory: vi.fn(),
  listTasks: vi.fn(),
  checkProjectName: vi.fn(),
  createProject: vi.fn(),
}));

const {
  getProjectListPreferences,
  updateProjectListPreferences,
  listProjectListViews,
  createProjectListView,
  updateProjectListView,
  deleteProjectListView,
} = vi.hoisted(() => ({
  getProjectListPreferences: vi.fn(),
  updateProjectListPreferences: vi.fn(),
  listProjectListViews: vi.fn(),
  createProjectListView: vi.fn(),
  updateProjectListView: vi.fn(),
  deleteProjectListView: vi.fn(),
}));

vi.mock("../api/client", async () => {
  const actual = await vi.importActual<typeof import("../api/client")>("../api/client");
  return {
    ...actual,
    listProjects,
    listPeople,
    listEligibleProjectManagers,
    getLifecycleStatuses,
    changeProjectStatus,
    deleteProject,
    getProject,
    getProjectHistory,
    listTasks,
    checkProjectName,
    createProject,
  };
});

vi.mock("../api/projectListViews", async () => {
  const actual = await vi.importActual<typeof import("../api/projectListViews")>("../api/projectListViews");
  return {
    ...actual,
    getProjectListPreferences,
    updateProjectListPreferences,
    listProjectListViews,
    createProjectListView,
    updateProjectListView,
    deleteProjectListView,
  };
});

const LIFECYCLE = [
  { code: "on_hold_cliente", label: "On hold pelo cliente", flow_position: null },
  { code: "preparacao", label: "Preparação", flow_position: 1 },
  { code: "construcao", label: "Construção", flow_position: 2 },
];

const DEFAULT_CONFIG: ProjectListConfig = {
  columns: ["project", "pm", "lifecycle", "progress", "next_task", "overdue", "warnings"],
  sort_by: "name",
  sort_direction: "asc",
  row_options: {
    show_row_actions: true,
    show_warning_tags: true,
    inline_controls: true,
  },
  filters: {
    search: "",
    status: "",
    lifecycle: ["on_hold_cliente", "preparacao", "construcao", "construido"],
    pm: "",
    active: "active",
    startFrom: "",
    startTo: "",
  },
};

const SAVED_VIEW = {
  id: "view-synthetic",
  name: "Obras prioritárias",
  config: {
    ...DEFAULT_CONFIG,
    columns: ["project", "pm", "lifecycle"] as const,
    sort_by: "power_kwp" as const,
    sort_direction: "desc" as const,
    filters: { ...DEFAULT_CONFIG.filters, lifecycle: [] },
  },
  created_at: "2026-10-16T09:00:00Z",
  updated_at: "2026-10-16T09:00:00Z",
};

function CurrentLocation() {
  const { pathname, search, hash } = useLocation();
  return <output data-testid="current-location">{`${pathname}${search}${hash}`}</output>;
}

function ProjectLinkWithState({ state }: { state: unknown }) {
  return <Link to="/projects/proj-1" state={state}>Abrir projeto</Link>;
}

describe("ProjectsList (filtros)", () => {
  beforeEach(() => {
    // Os painéis do topo começam fechados; estes testes usam-nos abertos.
    window.localStorage.setItem("op_pm.projects.panels", JSON.stringify({ search: true, filters: true, settings: true }));
    listProjects.mockReset();
    listPeople.mockReset();
    listEligibleProjectManagers.mockReset();
    getLifecycleStatuses.mockReset();
    changeProjectStatus.mockReset();
    deleteProject.mockReset();
    getProject.mockReset();
    getProjectHistory.mockReset();
    listTasks.mockReset();
    checkProjectName.mockReset();
    createProject.mockReset();
    getProjectListPreferences.mockReset();
    updateProjectListPreferences.mockReset();
    listProjectListViews.mockReset();
    createProjectListView.mockReset();
    updateProjectListView.mockReset();
    deleteProjectListView.mockReset();
    getProjectListPreferences.mockResolvedValue({ config: structuredClone(DEFAULT_CONFIG) });
    listProjectListViews.mockResolvedValue([]);
    updateProjectListPreferences.mockResolvedValue({ config: structuredClone(DEFAULT_CONFIG) });
    getLifecycleStatuses.mockResolvedValue(LIFECYCLE);
    getProject.mockResolvedValue(makeProject());
    getProjectHistory.mockResolvedValue([]);
    listTasks.mockResolvedValue([]);
    checkProjectName.mockResolvedValue([]);
    createProject.mockResolvedValue(makeProject({ id: "created-project", name: "Projeto Manual" }));
    listPeople.mockResolvedValue([{ id: "p-pm", display_name: "PM Sintético Um", email: null, is_active: true }]);
    listEligibleProjectManagers.mockResolvedValue([{ id: "p-pm", display_name: "PM Sintético Um" }]);
    listProjects.mockResolvedValue([
      makeProject(),
      makeProject({
        id: "proj-2",
        name: "Projeto Sintético Sem PM",
        has_pm: false,
        pm_display_name: null,
        pm_person_id: null,
        has_email: false,
        photos_pending_warning: true,
        overdue_tasks_count: 2,
      }),
    ]);
  });

  it("preserva o URL filtrado da lista ao abrir e regressar do detalhe pelo link Projetos", async () => {
    const origin = "/projects?search=Fotos+Pendentes&status=em_curso&estado=todos&pm=p-pm&active=all&startFrom=2026-01-10&startTo=2026-02-20&sort_by=created_at&sort_direction=desc&page=4#results";
    renderWithProviders(
      <>
        <Routes>
          <Route path="/projects" element={<ProjectsList />} />
          <Route path="/projects/:projectId" element={<ProjectDetail />} />
        </Routes>
        <CurrentLocation />
      </>,
      { me: makeMe({ permissions: ["project.view_all"] }), route: origin },
    );

    const projectLink = await screen.findByRole("link", { name: makeProject().name });
    expect(projectLink).toHaveAttribute("href", "/projects/proj-1");
    fireEvent.click(projectLink);
    await screen.findByRole("heading", { level: 1, name: makeProject().name });
    fireEvent.click(screen.getByRole("link", { name: /projetos/i }));

    await waitFor(() => expect(screen.getByTestId("current-location")).toHaveTextContent(origin));
    expect(screen.getByLabelText("Pesquisar")).toHaveValue("Fotos Pendentes");
    expect(screen.getByLabelText("Ordenar por")).toHaveValue("created_at");
    expect(screen.getByLabelText("Direção")).toHaveValue("desc");
  });

  it("usa /projects ao regressar de um detalhe aberto diretamente sem origem de lista", async () => {
    renderWithProviders(
      <>
        <Routes>
          <Route path="/projects" element={<ProjectsList />} />
          <Route path="/projects/:projectId" element={<ProjectDetail />} />
        </Routes>
        <CurrentLocation />
      </>,
      { me: makeMe({ permissions: ["project.view_all"] }), route: "/projects/proj-1?tab=cliente" },
    );

    await screen.findByRole("heading", { level: 1, name: makeProject().name });
    const projectsLink = screen.getByRole("link", { name: /projetos/i });
    expect(projectsLink).toHaveAttribute("href", "/projects");
    fireEvent.click(projectsLink);

    await waitFor(() => expect(screen.getByTestId("current-location")).toHaveTextContent("/projects"));
    expect(screen.getByLabelText("Pesquisar")).toHaveValue("");
  });

  it.each([
    ["destino externo", { from: { pathname: "https://evil.example/path", search: "?next=/projects", hash: "#x" } }],
    ["rota que não é a lista", { from: { pathname: "/projects/proj-2", search: "?search=Fotos", hash: "#results" } }],
    ["sufixo de pesquisa inválido", { from: { pathname: "/projects", search: "//evil.example", hash: "" } }],
  ])("ignora origem inválida (%s)", async (_description, state) => {
    renderWithProviders(
      <>
        <Routes>
          <Route path="/projects" element={<ProjectLinkWithState state={state} />} />
          <Route path="/projects/:projectId" element={<ProjectDetail />} />
        </Routes>
        <CurrentLocation />
      </>,
      { me: makeMe({ permissions: ["project.view_all"] }), route: "/projects" },
    );

    fireEvent.click(screen.getByRole("link", { name: "Abrir projeto" }));
    await screen.findByRole("heading", { level: 1, name: makeProject().name });
    expect(screen.getByRole("link", { name: /projetos/i })).toHaveAttribute("href", "/projects");
  });

  it("carrega só projetos ativos por omissão e mostra os avisos de cada projeto", async () => {
    renderWithProviders(<ProjectsList />, { me: makeMe() });

    expect(await screen.findByText("Projeto Sintético Sem PM")).toBeInTheDocument();
    expect(listProjects).toHaveBeenLastCalledWith(expect.objectContaining({ is_active: true }));
    expect(screen.getByText("2 projetos em curso")).toBeInTheDocument();
    expect(screen.getByText("Fotos pendentes")).toBeInTheDocument();
    expect(screen.getAllByTitle(/^Progresso:/)).toHaveLength(2);
  });

  it("não mostra o badge de estado das tarefas em projetos sem âmbito (só os com âmbito)", async () => {
    listProjects.mockResolvedValue([
      makeProject({ name: "Projeto Com Âmbito", status: "em_curso" }),
      makeProject({ id: "proj-foreign", name: "Projeto Alheio", can_view_project_scope: false, status: "nao_iniciado" }),
    ]);
    renderWithProviders(<ProjectsList />, { me: makeMe() });

    expect(await screen.findByText("Projeto Alheio")).toBeInTheDocument();
    expect(screen.getAllByText("Em curso").length).toBeGreaterThan(0);
    // a opção "Não iniciado" do filtro de tarefas existe sempre; o badge só nas linhas com âmbito
    expect(screen.queryAllByText("Não iniciado").filter((el) => el.tagName !== "OPTION")).toHaveLength(0);
  });

  it("identifica a região como lista de projetos sem prometer deslize em cartões", async () => {
    const { container } = renderWithProviders(<ProjectsList />, { me: makeMe() });

    expect(await screen.findByText("Projeto Sintético Sem PM")).toBeInTheDocument();
    expect(container.querySelector(".projects-page")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Lista de projetos" })).toHaveAttribute("tabindex", "0");
  });

  it("envia os filtros de estado, PM e datas ao servidor", async () => {
    renderWithProviders(<ProjectsList />, { me: makeMe() });
    await screen.findByText("Projeto Sintético Sem PM");
    await screen.findByRole("option", { name: "PM Sintético Um" });

    fireEvent.change(screen.getByLabelText("Tarefas"), { target: { value: "concluido" } });
    fireEvent.change(screen.getByLabelText("PM"), { target: { value: "p-pm" } });
    fireEvent.change(screen.getByLabelText("Início a partir de"), { target: { value: "2026-09-01" } });
    fireEvent.change(screen.getByLabelText("Início até"), { target: { value: "2026-09-30" } });

    await waitFor(() =>
      expect(listProjects).toHaveBeenLastCalledWith({
        q: undefined,
        status: "concluido",
        pm_person_id: "p-pm",
        lifecycle_status: ["on_hold_cliente", "preparacao", "construcao", "construido"],
        is_active: true,
        start_from: "2026-09-01",
        start_to: "2026-09-30",
      })
    );
  });

  it("agrupa por estado do ciclo de vida, mostra contagens e preserva o total global", async () => {
    getLifecycleStatuses.mockResolvedValue([
      { code: "preparacao", label: "Preparação", flow_position: 1 },
      { code: "construcao", label: "Construção", flow_position: 2 },
    ]);
    listProjects.mockResolvedValue([
      makeProject({ id: "proj-construcao-1", name: "Projeto Construção 1", lifecycle_status: "construcao", status: "concluido" }),
      makeProject({ id: "proj-preparacao", name: "Projeto Preparação", lifecycle_status: "preparacao", status: "nao_iniciado" }),
      makeProject({ id: "proj-construcao-2", name: "Projeto Construção 2", lifecycle_status: "construcao", status: "em_curso" }),
    ]);

    renderWithProviders(<ProjectsList />, { me: makeMe() });

    expect(await screen.findByText("Projeto Construção 2")).toBeInTheDocument();
    expect(screen.getByText("3 projetos em curso")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Recolher grupo Preparação (1 projeto)" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "Recolher grupo Construção (2 projetos)" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Projeto Construção 1")).toBeInTheDocument();
  });

  it("mantém a edição de PM autorizada e apenas a leitura quando a permissão falta", async () => {
    listProjects.mockResolvedValue([
      makeProject({ id: "proj-editavel", name: "Projeto Editável", editable_fields: ["pm_person_id"] }),
      makeProject({ id: "proj-leitura", name: "Projeto Só Leitura", editable_fields: [], pm_display_name: "PM Sintético Um" }),
    ]);

    renderWithProviders(<ProjectsList />, { me: makeMe() });

    expect(await screen.findByText("Projeto Só Leitura")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Alterar PM de Projeto Editável/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Alterar PM de Projeto Só Leitura/ })).not.toBeInTheDocument();
    expect(screen.getByRole("img", { name: "PM: PM Sintético Um" })).toBeInTheDocument();
  });

  it("permite fechar um grupo e conserva o estado fechado depois de recarregar por filtro", async () => {
    const firstResult = [
      makeProject({ id: "proj-construcao", name: "Projeto Construção", lifecycle_status: "construcao" }),
      makeProject({ id: "proj-preparacao", name: "Projeto Preparação", lifecycle_status: "preparacao" }),
    ];
    listProjects.mockResolvedValueOnce(firstResult).mockResolvedValueOnce([firstResult[0]]);
    getLifecycleStatuses.mockResolvedValue([
      { code: "preparacao", label: "Preparação", flow_position: 1 },
      { code: "construcao", label: "Construção", flow_position: 2 },
    ]);

    renderWithProviders(<ProjectsList />, { me: makeMe() });
    expect(await screen.findByText("Projeto Construção")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Recolher grupo Construção (1 projeto)" }));
    expect(screen.getByRole("button", { name: "Expandir grupo Construção (1 projeto)" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("link", { name: "Projeto Construção" })).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Tarefas"), { target: { value: "concluido" } });
    await waitFor(() => expect(listProjects).toHaveBeenLastCalledWith(expect.objectContaining({ status: "concluido" })));
    expect(screen.getByRole("button", { name: "Expandir grupo Construção (1 projeto)" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("link", { name: "Projeto Construção" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Expandir todos" }));
    expect(screen.getByRole("button", { name: "Recolher grupo Construção (1 projeto)" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Projeto Construção")).toBeInTheDocument();
  });

  it("mostra o estado do projeto e filtra por vários estados no servidor", async () => {
    listProjects.mockResolvedValue([
      makeProject({ lifecycle_status: "construcao" }),
      makeProject({ id: "proj-2", name: "Projeto Sintético Sem PM", lifecycle_status: null }),
    ]);
    renderWithProviders(<ProjectsList />, { me: makeMe() });
    await screen.findByText("Projeto Sintético Sem PM");

    // Rótulo vindo do servidor (não do código) e "Sem estado" quando não há.
    expect(await screen.findAllByText("Construção")).not.toHaveLength(0);
    expect(screen.getAllByText("Sem estado").length).toBeGreaterThan(0);

    fireEvent.click(await screen.findByRole("button", { name: "Todos" }));
    fireEvent.click(await screen.findByLabelText("On hold pelo cliente"));
    fireEvent.click(screen.getByLabelText("Preparação"));
    await waitFor(() =>
      expect(listProjects).toHaveBeenLastCalledWith(
        expect.objectContaining({ lifecycle_status: ["on_hold_cliente", "preparacao"] })
      )
    );
    fireEvent.click(screen.getByLabelText("On hold pelo cliente"));
    await waitFor(() =>
      expect(listProjects).toHaveBeenLastCalledWith(expect.objectContaining({ lifecycle_status: ["preparacao"] }))
    );
  });

  it("mostra o controlo de estado autorizado na lista e atualiza a linha após guardar", async () => {
    const project = makeProject({ id: "proj-status", name: "Projeto com estado editável", lifecycle_status: "preparacao", can_change_status: true });
    const changed = makeProject({ ...project, lifecycle_status: "construcao" });
    listProjects.mockResolvedValue([project]);
    changeProjectStatus.mockResolvedValue({ project: changed, warning: null });

    renderWithProviders(<ProjectsList />, { me: makeMe() });
    expect(await screen.findByText("Projeto com estado editável")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Alterar estado de Projeto com estado editável/ }));
    expect(screen.getByRole("radio", { name: "Preparação" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("radio", { name: "Construção" }));

    await waitFor(() => expect(changeProjectStatus).toHaveBeenCalledWith("proj-status", "construcao"));
    expect((await screen.findAllByText("Construção")).length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("não mostra o controlo de estado sem a flag do servidor", async () => {
    listProjects.mockResolvedValue([makeProject({ id: "proj-status-readonly", name: "Projeto sem estado editável", can_change_status: false })]);

    renderWithProviders(<ProjectsList />, { me: makeMe() });
    await screen.findByText("Projeto sem estado editável");
    expect(screen.queryByRole("button", { name: "Alterar estado" })).not.toBeInTheDocument();
  });

  it("mostra o erro ao alterar o estado na lista e mantém o painel aberto", async () => {
    const project = makeProject({ id: "proj-status-error", name: "Projeto com erro de estado", lifecycle_status: "preparacao", can_change_status: true });
    listProjects.mockResolvedValue([project]);
    const actual = await vi.importActual<typeof import("../api/client")>("../api/client");
    changeProjectStatus.mockRejectedValue(new actual.ApiError(403, "Sem permissão para alterar o estado deste projeto."));

    renderWithProviders(<ProjectsList />, { me: makeMe() });
    await screen.findByText("Projeto com erro de estado");
    fireEvent.click(screen.getByRole("button", { name: /^Alterar estado de Projeto com erro de estado/ }));
    fireEvent.click(screen.getByRole("radio", { name: "Construção" }));

    expect(await screen.findByText("Sem permissão para alterar o estado deste projeto.")).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Estado de Projeto com erro de estado" })).toBeInTheDocument();
  });

  it("abre nos projetos em curso e o botão Todos tira o filtro de estado (fica no URL)", async () => {
    renderWithProviders(<ProjectsList />, { me: makeMe() });
    await screen.findByText("Projeto Sintético Sem PM");

    expect(listProjects).toHaveBeenLastCalledWith(
      expect.objectContaining({ lifecycle_status: ["on_hold_cliente", "preparacao", "construcao", "construido"] })
    );
    expect(screen.getByText("Em curso", { selector: "summary" })).toBeInTheDocument();
    expect(screen.getByText("2 projetos em curso")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Todos" }));
    await waitFor(() => expect(listProjects).toHaveBeenLastCalledWith(expect.objectContaining({ lifecycle_status: undefined })));
    expect(screen.getByText("Todos", { selector: "summary" })).toBeInTheDocument();
  });

  it("?estado=todos abre sem filtro de estado", async () => {
    renderWithProviders(<ProjectsList />, { me: makeMe(), route: "/projects?estado=todos" });
    await screen.findByText("Projeto Sintético Sem PM");
    expect(listProjects).toHaveBeenLastCalledWith(expect.objectContaining({ lifecycle_status: undefined }));
  });

  it("pesquisa por projeto/cliente depois de uma breve pausa", async () => {
    renderWithProviders(<ProjectsList />, { me: makeMe() });
    await screen.findByText("Projeto Sintético Sem PM");

    fireEvent.change(screen.getByLabelText("Pesquisar"), { target: { value: "cliente x" } });
    await waitFor(() => expect(listProjects).toHaveBeenLastCalledWith(expect.objectContaining({ q: "cliente x" })));
  });

  it("mostra estado vazio com opção de limpar filtros", async () => {
    renderWithProviders(<ProjectsList />, { me: makeMe() });
    await screen.findByText("Projeto Sintético Sem PM");

    listProjects.mockResolvedValue([]);
    fireEvent.change(screen.getByLabelText("Situação"), { target: { value: "inactive" } });

    expect(await screen.findByText("Nenhum projeto encontrado")).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: /Limpar filtros/ })[0]);
    await waitFor(() => expect(listProjects).toHaveBeenLastCalledWith(expect.objectContaining({ is_active: true })));
  });

  it("toApiFilters traduz 'todos' para ausência de filtro", () => {
    expect(toApiFilters({ search: "  ", status: "", lifecycle: [], pm: "", active: "all", startFrom: "", startTo: "" })).toEqual({
      q: undefined,
      status: undefined,
      lifecycle_status: undefined,
      pm_person_id: undefined,
      is_active: undefined,
      start_from: undefined,
      start_to: undefined,
    });
  });

  it("permite esconder, reordenar e restaurar colunas sem destruir os grupos", async () => {
    renderWithProviders(<ProjectsList />, { me: makeMe() });
    await screen.findByText("Projeto Sintético Sem PM");
    const table = screen.getByRole("table");
    const headings = () => [...table.querySelectorAll("thead th")].map((cell) => cell.textContent);

    // O nome vem sempre primeiro e o estado é o agrupamento (sem coluna própria).
    const saved = ["Nome", "PM", "Progresso", "Próxima tarefa", "Atrasadas", "Avisos"];
    expect(headings()).toEqual(saved);
    fireEvent.click(screen.getByRole("button", { name: "Personalizar lista" }));
    expect(screen.getByRole("dialog", { name: "Personalizar lista" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Mostrar PM" }));
    expect(headings()).toEqual(["Nome", "Progresso", "Próxima tarefa", "Atrasadas", "Avisos"]);
    fireEvent.click(screen.getByRole("button", { name: "Descer coluna Tarefas e progresso" }));
    expect(headings()).toEqual(["Nome", "Próxima tarefa", "Progresso", "Atrasadas", "Avisos"]);
    fireEvent.click(screen.getByRole("button", { name: "Restaurar colunas padrão" }));
    expect(headings()).toEqual([
      "Nome", "PM", "kWp", "Visita técnica", "P.E.", "FPS", "Registo DGEG", "Cert. provisório", "Instalador", "Progresso", "Próxima tarefa", "Atrasadas", "Avisos",
    ]);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Personalizar lista" })).not.toBeInTheDocument();
  });

  it("renderiza as colunas pela ordem da preferência guardada", async () => {
    getProjectListPreferences.mockResolvedValue({
      config: { ...DEFAULT_CONFIG, columns: ["notes", "client", "project", "contact"] },
    });
    renderWithProviders(<ProjectsList />, { me: makeMe() });

    await screen.findByRole("columnheader", { name: "Notas" });
    const headings = [...screen.getByRole("table").querySelectorAll("thead th")].map((cell) => cell.textContent);
    expect(headings).toEqual(["Nome", "Notas", "Cliente", "Contacto"]);
  });

  it("aplica opções de linha sem ultrapassar as permissões devolvidas pela API", async () => {
    const project = makeProject({
      can_delete: true,
      can_change_status: true,
      editable_fields: ["pm_person_id"],
      has_email: false,
      has_contact: false,
      has_coordinates: false,
    });
    listProjects.mockResolvedValue([project]);
    renderWithProviders(<ProjectsList />, { me: makeMe(), route: "/projects?estado=todos" });

    await screen.findByRole("button", { name: "Apagar projeto" });
    expect(screen.getByText("sem email")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: new RegExp(`^Alterar PM de ${project.name}`) })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: new RegExp(`^Alterar estado de ${project.name}`) })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Personalizar lista" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Mostrar ações na linha" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Mostrar etiquetas de aviso" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Controlos editáveis inline" }));

    expect(screen.queryByRole("button", { name: "Apagar projeto" })).not.toBeInTheDocument();
    expect(screen.queryByText("sem email")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: new RegExp(`^Alterar PM de ${project.name}`) })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: new RegExp(`^Alterar estado de ${project.name}`) })).not.toBeInTheDocument();
    expect(screen.getByRole("img", { name: "PM: PM Sintético Um" })).toBeInTheDocument();
    expect(screen.getAllByText("Construção").length).toBeGreaterThan(0);
  });

  it("mostra um traço para campos nulos nas novas colunas", async () => {
    const project = makeProject({
      client_name: null,
      address: null,
      client_contact: null,
      client_email: null,
      notes: null as never,
    });
    getProjectListPreferences.mockResolvedValue({
      config: { ...DEFAULT_CONFIG, columns: ["client", "address", "contact", "notes"] },
    });
    listProjects.mockResolvedValue([project]);
    renderWithProviders(<ProjectsList />, { me: makeMe() });

    await screen.findByRole("columnheader", { name: "Notas" });
    const row = screen.getByRole("table").querySelector("tr.cu-row");
    expect([...row!.querySelectorAll("td")].slice(1).map((cell) => cell.textContent?.trim())).toEqual(["–", "–", "—", "–"]);
  });

  it("aplica uma vista pessoal e só confirma atualizar, renomear e remover após a API responder", async () => {
    listProjectListViews.mockResolvedValue([SAVED_VIEW]);
    createProjectListView.mockResolvedValue({ ...SAVED_VIEW, id: "view-new", name: "Nova vista" });
    updateProjectListView.mockResolvedValue({ ...SAVED_VIEW, name: "Vista renomeada" });
    deleteProjectListView.mockResolvedValue(undefined);
    const prompt = vi.spyOn(window, "prompt");
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);

    renderWithProviders(<ProjectsList />, { me: makeMe() });
    await screen.findByRole("option", { name: "Obras prioritárias" });
    fireEvent.change(screen.getByLabelText("Vistas pessoais"), { target: { value: SAVED_VIEW.id } });
    fireEvent.click(screen.getByRole("button", { name: "Aplicar vista" }));
    await waitFor(() => expect(screen.getByLabelText("Ordenar por")).toHaveValue("power_kwp"));
    expect(listProjects).toHaveBeenLastCalledWith(expect.objectContaining({ lifecycle_status: undefined }));
    expect(screen.queryByRole("columnheader", { name: "Progresso" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Atualizar vista" }));
    await waitFor(() => expect(updateProjectListView).toHaveBeenCalledWith(SAVED_VIEW.id, { config: expect.any(Object) }));

    prompt.mockReturnValue("Vista renomeada");
    fireEvent.click(screen.getByRole("button", { name: "Renomear vista" }));
    await waitFor(() => expect(updateProjectListView).toHaveBeenCalledWith(SAVED_VIEW.id, { name: "Vista renomeada" }));
    expect(await screen.findByRole("option", { name: "Vista renomeada" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Eliminar vista" }));
    await waitFor(() => expect(deleteProjectListView).toHaveBeenCalledWith(SAVED_VIEW.id));
    expect(screen.queryByRole("option", { name: "Vista renomeada" })).not.toBeInTheDocument();
    expect(confirm).toHaveBeenCalledWith("Eliminar a vista «Vista renomeada»?");
    prompt.mockRestore();
    confirm.mockRestore();
  });

  it("guarda a preferência de abertura com o DTO completo e mantém as colunas ao limpar filtros", async () => {
    renderWithProviders(<ProjectsList />, { me: makeMe() });
    await screen.findByText("Projeto Sintético Sem PM");
    fireEvent.change(screen.getByLabelText("Tarefas"), { target: { value: "concluido" } });
    fireEvent.click(screen.getByRole("button", { name: "Personalizar lista" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Mostrar PM" }));
    fireEvent.click(screen.getByRole("button", { name: "Fechar personalização da lista" }));
    fireEvent.click(screen.getByRole("button", { name: "Guardar preferência de abertura" }));

    await waitFor(() =>
      expect(updateProjectListPreferences).toHaveBeenCalledWith(
        expect.objectContaining({
          columns: ["project", "lifecycle", "progress", "next_task", "overdue", "warnings"],
          filters: expect.objectContaining({ status: "concluido" }),
        })
      )
    );
    expect(await screen.findAllByText("Preferência de abertura guardada.")).not.toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: /Limpar filtros/ }));
    expect(screen.queryByRole("columnheader", { name: "PM" })).not.toBeInTheDocument();
  });

  it("não deixa uma preferência atrasada substituir URL explícito ou interação manual", async () => {
    let resolvePreference!: (value: { config: typeof DEFAULT_CONFIG }) => void;
    getProjectListPreferences.mockReturnValue(new Promise((resolve) => { resolvePreference = resolve; }));
    const firstRender = renderWithProviders(<ProjectsList />, { me: makeMe() });
    await screen.findByRole("option", { name: "PM Sintético Um" });
    fireEvent.change(screen.getByLabelText("PM"), { target: { value: "p-pm" } });
    resolvePreference({
      config: {
        ...DEFAULT_CONFIG,
        columns: ["project"],
        filters: { ...DEFAULT_CONFIG.filters, pm: "outro-pm" },
      },
    });
    await waitFor(() => expect(screen.getByLabelText("PM")).toHaveValue("p-pm"));
    expect(screen.queryByRole("columnheader", { name: "PM" })).toBeInTheDocument();

    firstRender.unmount();
    getProjectListPreferences.mockResolvedValue({
      config: { ...DEFAULT_CONFIG, columns: ["project"], filters: { ...DEFAULT_CONFIG.filters, pm: "p-pm", lifecycle: [] } },
    });
    renderWithProviders(<ProjectsList />, { me: makeMe(), route: "/projects?estado=todos" });
    await screen.findByText("Projeto Sintético Sem PM");
    expect(screen.getByLabelText("PM")).toHaveValue("");
    expect(screen.getByRole("columnheader", { name: "Nome" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "PM" })).toBeInTheDocument();
  });

  it("mostra o acesso a projetos apagados apenas com project.restore", async () => {
    const withoutPermission = renderWithProviders(<ProjectsList />, { me: makeMe(), route: "/projects?estado=todos" });
    expect(await screen.findByText("Projeto Sintético Sem PM")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Projetos apagados" })).not.toBeInTheDocument();
    withoutPermission.unmount();

    renderWithProviders(<ProjectsList />, {
      me: makeMe({ permissions: ["project.view_all", "project.restore"] }),
      route: "/projects?estado=todos",
    });
    expect(await screen.findByRole("link", { name: "Projetos apagados" })).toHaveAttribute("href", "/projects/deleted");
  });

  it("mostra apagar apenas quando can_delete vem ativo e exige motivo antes de refrescar a lista", async () => {
    const deletable = Object.assign(makeProject(), { can_delete: true });
    listProjects.mockResolvedValueOnce([deletable]).mockResolvedValueOnce([]);
    deleteProject.mockResolvedValue(undefined);
    renderWithProviders(<ProjectsList />, { me: makeMe(), route: "/projects?estado=todos" });

    await screen.findByText(deletable.name);
    fireEvent.click(screen.getByRole("button", { name: "Apagar projeto" }));
    const dialog = screen.getByRole("dialog", { name: "Apagar projeto" });
    expect(dialog).toBeInTheDocument();
    expect(screen.getByLabelText("Motivo da remoção")).toBeRequired();
    expect(deleteProject).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("Motivo da remoção"), { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar remoção" }));
    expect(await screen.findByText("Indique o motivo da remoção.")).toBeInTheDocument();
    expect(deleteProject).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("Motivo da remoção"), { target: { value: "  Projeto duplicado  " } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar remoção" }));
    await waitFor(() => expect(deleteProject).toHaveBeenCalledWith(deletable.id, "Projeto duplicado"));
    await screen.findByText("Nenhum projeto encontrado");
    expect(listProjects).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("dialog", { name: "Apagar projeto" })).not.toBeInTheDocument();
  });

  it("mantém o diálogo e apresenta erro quando o servidor recusa a remoção", async () => {
    const deletable = Object.assign(makeProject(), { can_delete: true });
    listProjects.mockResolvedValue([deletable]);
    deleteProject.mockRejectedValue(new Error("Sem permissão para apagar projetos."));
    renderWithProviders(<ProjectsList />, { me: makeMe(), route: "/projects?estado=todos" });

    await screen.findByText(deletable.name);
    fireEvent.click(screen.getByRole("button", { name: "Apagar projeto" }));
    fireEvent.change(screen.getByLabelText("Motivo da remoção"), { target: { value: "Duplicado" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar remoção" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Sem permissão para apagar projetos.");
    expect(screen.getByRole("dialog", { name: "Apagar projeto" })).toBeInTheDocument();
  });

  it("não mostra o botão de apagar quando can_delete está falso", async () => {
    listProjects.mockResolvedValue([Object.assign(makeProject(), { can_delete: false })]);
    renderWithProviders(<ProjectsList />, { me: makeMe(), route: "/projects?estado=todos" });

    await screen.findByText(makeProject().name);
    expect(screen.queryByRole("button", { name: "Apagar projeto" })).not.toBeInTheDocument();
  });

  it("mostra erros de carregar e gravar vistas sem falso sucesso", async () => {
    listProjectListViews.mockRejectedValue(new Error("Vistas indisponíveis"));
    updateProjectListPreferences.mockRejectedValue(new Error("Preferência recusada"));
    renderWithProviders(<ProjectsList />, { me: makeMe() });
    await screen.findByText("Projeto Sintético Sem PM");
    expect(await screen.findByText("Vistas indisponíveis")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Guardar preferência de abertura" }));
    expect(await screen.findByText("Preferência recusada")).toBeInTheDocument();
    expect(screen.queryByText("Preferência de abertura guardada.")).not.toBeInTheDocument();
  });

  it("mostra os quatro indicadores de pagamentos por ordem com nomes acessíveis e tooltip", async () => {
    listProjects.mockResolvedValue([
      makeProject({
        payments: {
          adjudicacao: true,
          entrada_obra: false,
          fim_obra: true,
          certificado_final: false,
        },
      }),
    ]);
    const { container } = renderWithProviders(<ProjectsList />, {
      me: makeMe({ permissions: ["project.view_all", "payment.view"] }),
      route: "/projects?estado=todos",
    });

    const header = await screen.findByRole("columnheader", { name: "Pagamentos" });
    expect(header.getAttribute("title")).toMatch(/Adjudicação/);
    expect(container.querySelectorAll(".cu-pay [aria-label], .cu-pay [title]").length).toBeGreaterThanOrEqual(4);
  });

  it("não mostra nem oferece a coluna Pagamentos sem payment.view", async () => {
    listProjects.mockResolvedValue([makeProject({ payments: null })]);
    renderWithProviders(<ProjectsList />, {
      me: makeMe({ permissions: ["project.view_all"] }),
      route: "/projects?estado=todos",
    });

    await screen.findByText(makeProject().name);
    expect(screen.queryByRole("columnheader", { name: "Pagamentos" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Personalizar lista" }));
    expect(screen.queryByLabelText("Mostrar Pagamentos")).not.toBeInTheDocument();
  });

  it("usa Projeto como fallback visual quando a preferência só tem Pagamentos sem permissão", async () => {
    const project = makeProject({
      payments: {
        adjudicacao: true,
        entrada_obra: true,
        fim_obra: false,
        certificado_final: true,
      },
    });
    getProjectListPreferences.mockResolvedValue({
      config: { ...DEFAULT_CONFIG, columns: ["payments"] },
    });
    listProjects.mockResolvedValue([project]);

    renderWithProviders(<ProjectsList />, {
      me: makeMe({ permissions: ["project.view_all"] }),
      route: "/projects?estado=todos",
    });

    expect(await screen.findByRole("columnheader", { name: "Nome" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: project.name })).toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Pagamentos" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Adjudicação|Entrada de Obra|Fim de Obra/)).not.toBeInTheDocument();
    expect(updateProjectListPreferences).not.toHaveBeenCalled();
  });

  it("mostra o botão de criação manual apenas com project.edit_all", async () => {
    const result = renderWithProviders(<ProjectsList />, {
      me: makeMe({ permissions: ["project.view_all"] }),
    });
    await screen.findByLabelText("Pesquisar");
    expect(screen.queryByRole("button", { name: "Novo projeto" })).not.toBeInTheDocument();
    result.unmount();

    renderWithProviders(<ProjectsList />, {
      me: makeMe({ permissions: ["project.view_all", "project.edit_all"] }),
    });
    const createButton = await screen.findByRole("button", { name: "Novo projeto" });
    expect(createButton).toBeInTheDocument();
    expect(createButton).toHaveClass("btn");
    expect(createButton).not.toHaveClass("btn--sm");
  });

  it("valida o nome e impede submeter um projeto duplicado", async () => {
    checkProjectName.mockResolvedValue([{ id: "existing-project", name: "Instalação Solar" }]);
    renderWithProviders(<ProjectsList />, {
      me: makeMe({ permissions: ["project.view_all", "project.edit_all"] }),
    });
    fireEvent.click(await screen.findByRole("button", { name: "Novo projeto" }));

    fireEvent.click(screen.getByRole("button", { name: "Criar projeto" }));
    expect(await screen.findByText("Indique o nome do projeto.")).toBeInTheDocument();
    expect(createProject).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("Nome do projeto *"), { target: { value: "  INSTALACAO   SOLAR " } });
    expect(await screen.findByText(/Já existe um projeto com este nome:/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Criar projeto" })).toBeDisabled();
    expect(screen.getByLabelText("Nome do projeto *").getAttribute("aria-describedby")).toContain("create-project-name-duplicate");
    expect(createProject).not.toHaveBeenCalled();
  });

  it("avisa sobre um prefixo repetido sem bloquear outra fase", async () => {
    checkProjectName.mockResolvedValue([{ id: "existing-phase", name: "4821_Fase A" }]);
    renderWithProviders(<ProjectsList />, {
      me: makeMe({ permissions: ["project.view_all", "project.edit_all"] }),
    });
    fireEvent.click(await screen.findByRole("button", { name: "Novo projeto" }));
    fireEvent.change(screen.getByLabelText("Nome do projeto *"), { target: { value: "4821 Fase B" } });

    expect(await screen.findByText(/Pode continuar se for outra fase/)).toBeInTheDocument();
    expect(checkProjectName).toHaveBeenCalledWith("4821 Fase B");
    expect(screen.getByRole("button", { name: "Criar projeto" })).toBeEnabled();
    expect(screen.getByLabelText("Nome do projeto *").getAttribute("aria-describedby")).toContain("create-project-name-prefix");
  });

  it("cria o projeto pela API e navega para o detalhe", async () => {
    renderWithProviders(
      <>
        <Routes>
          <Route path="/projects" element={<ProjectsList />} />
          <Route path="/projects/:projectId" element={<p>Detalhe do projeto</p>} />
        </Routes>
        <CurrentLocation />
      </>,
      {
        me: makeMe({ permissions: ["project.view_all", "project.edit_all"] }),
        route: "/projects?estado=todos",
      },
    );
    fireEvent.click(await screen.findByRole("button", { name: "Novo projeto" }));
    fireEvent.change(screen.getByLabelText("Nome do projeto *"), { target: { value: "  Projeto Manual  " } });
    fireEvent.change(screen.getByLabelText("Cliente"), { target: { value: "  Cliente Sintético  " } });
    fireEvent.change(screen.getByLabelText("Contacto"), { target: { value: "  Pessoa Cliente  " } });
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: " cliente@example.invalid " } });
    fireEvent.change(screen.getByLabelText("Morada"), { target: { value: "  Rua Sintética  " } });
    fireEvent.change(screen.getByLabelText("Potência original"), { target: { value: " 12,5 kWp " } });
    fireEvent.change(screen.getByLabelText("Função"), { target: { value: "  instalador  " } });
    fireEvent.change(screen.getByLabelText("Equipamento"), { target: { value: "  Painéis  " } });
    fireEvent.change(screen.getByLabelText("Injeção"), { target: { value: "  Rede  " } });
    fireEvent.change(screen.getByLabelText("Operação e manutenção"), { target: { value: "  Plano O&M  " } });
    fireEvent.change(screen.getByLabelText("Pressupostos comerciais"), { target: { value: "  Pressuposto  " } });
    fireEvent.change(screen.getByLabelText("Ano de adjudicação"), { target: { value: " 2026 " } });
    fireEvent.change(screen.getByLabelText("Notas gerais"), { target: { value: "  Nota geral  " } });
    await waitFor(() => expect(checkProjectName).toHaveBeenCalledWith("Projeto Manual"));
    fireEvent.click(screen.getByRole("button", { name: "Criar projeto" }));

    await screen.findByText("Detalhe do projeto");
    expect(createProject).toHaveBeenCalledWith({
      name: "Projeto Manual",
      client_name: "Cliente Sintético",
      client_contact: "Pessoa Cliente",
      client_email: "cliente@example.invalid",
      address: "Rua Sintética",
      power_raw: "12,5 kWp",
      role: "instalador",
      equipment_notes: "Painéis",
      injection_notes: "Rede",
      om_notes: "Plano O&M",
      commercial_assumptions: "Pressuposto",
      award_year_raw: "2026",
      notes: "Nota geral",
      lifecycle_status: "on_hold_cliente",
    });
    expect(screen.getByTestId("current-location")).toHaveTextContent("/projects/created-project");
  });

  it("oferece apenas gestores elegíveis no seletor de PM", async () => {
    listPeople.mockResolvedValue([
      { id: "p-pm", display_name: "PM Sintético Um", is_active: true },
      { id: "p-other", display_name: "Pessoa Ativa sem papel PM", is_active: true },
    ]);
    listEligibleProjectManagers.mockResolvedValue([{ id: "p-pm", display_name: "PM Sintético Um" }]);
    renderWithProviders(<ProjectsList />, { me: makeMe({ permissions: ["project.view_all", "project.edit_all"] }) });
    fireEvent.click(await screen.findByRole("button", { name: "Novo projeto" }));
    const dialog = screen.getByRole("dialog", { name: "Novo projeto" });
    const dialogQueries = within(dialog);
    await dialogQueries.findByLabelText("PM");
    expect(await dialogQueries.findByRole("option", { name: "PM Sintético Um" })).toBeInTheDocument();
    expect(dialogQueries.queryByRole("option", { name: "Pessoa Ativa sem papel PM" })).not.toBeInTheDocument();
    expect(listEligibleProjectManagers).toHaveBeenCalledOnce();
  });

  it("mostra loading e erro do catálogo de gestores elegíveis", async () => {
    let rejectManagers: ((error: Error) => void) | undefined;
    listEligibleProjectManagers.mockImplementation(() => new Promise((_, reject) => { rejectManagers = reject; }));
    renderWithProviders(<ProjectsList />, { me: makeMe({ permissions: ["project.view_all", "project.edit_all"] }) });
    fireEvent.click(await screen.findByRole("button", { name: "Novo projeto" }));
    const dialog = screen.getByRole("dialog", { name: "Novo projeto" });
    const dialogQueries = within(dialog);
    expect(dialogQueries.getByRole("status")).toHaveTextContent("A carregar gestores de projeto");
    rejectManagers?.(new Error("indisponível"));
    expect(await dialogQueries.findByRole("alert")).toHaveTextContent("Não foi possível carregar os gestores de projeto.");
    expect(dialogQueries.getByLabelText("PM")).toBeDisabled();
  });

  it("mostra erros de latitude inválida sem a descartar", async () => {
    renderWithProviders(<ProjectsList />, {
      me: makeMe({ permissions: ["project.view_all", "project.edit_all"] }),
    });
    fireEvent.click(await screen.findByRole("button", { name: "Novo projeto" }));
    fireEvent.change(screen.getByLabelText("Nome do projeto *"), { target: { value: "Projeto Coordenadas" } });
    fireEvent.change(screen.getByLabelText("Latitude"), { target: { value: "91" } });
    await waitFor(() => expect(checkProjectName).toHaveBeenCalledWith("Projeto Coordenadas"));
    fireEvent.click(screen.getByRole("button", { name: "Criar projeto" }));

    expect(await screen.findByText("Latitude deve estar entre -90 e 90.")).toBeInTheDocument();
    expect(createProject).not.toHaveBeenCalled();
  });

  it("mostra o detalhe devolvido por uma resposta 422 da API", async () => {
    createProject.mockRejectedValue(new ApiError(422, "A potência tem de ser igual ou superior a zero."));
    renderWithProviders(<ProjectsList />, {
      me: makeMe({ permissions: ["project.view_all", "project.edit_all"] }),
    });
    fireEvent.click(await screen.findByRole("button", { name: "Novo projeto" }));
    fireEvent.change(screen.getByLabelText("Nome do projeto *"), { target: { value: "Projeto Potência" } });
    await waitFor(() => expect(checkProjectName).toHaveBeenCalledWith("Projeto Potência"));
    fireEvent.change(screen.getByLabelText("Potência (kWp)"), { target: { value: "5" } });
    fireEvent.click(screen.getByRole("button", { name: "Criar projeto" }));

    expect(await screen.findByText("A potência tem de ser igual ou superior a zero.")).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Novo projeto" })).toBeInTheDocument();
  });

  it("não fecha com Escape enquanto a criação está em curso", async () => {
    let finishCreate: ((project: ReturnType<typeof makeProject>) => void) | undefined;
    createProject.mockImplementation(() => new Promise((resolve) => {
      finishCreate = resolve;
    }));
    renderWithProviders(<ProjectsList />, {
      me: makeMe({ permissions: ["project.view_all", "project.edit_all"] }),
    });
    fireEvent.click(await screen.findByRole("button", { name: "Novo projeto" }));
    fireEvent.change(screen.getByLabelText("Nome do projeto *"), { target: { value: "Projeto Em Curso" } });
    await waitFor(() => expect(checkProjectName).toHaveBeenCalledWith("Projeto Em Curso"));
    fireEvent.click(screen.getByRole("button", { name: "Criar projeto" }));
    await waitFor(() => expect(createProject).toHaveBeenCalled());
    fireEvent.keyDown(document, { key: "Escape" });

    expect(screen.getByRole("dialog", { name: "Novo projeto" })).toBeInTheDocument();
    finishCreate?.(makeProject({ id: "created-project" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Novo projeto" })).not.toBeInTheDocument());
  });
});

describe("ProjectsList (painéis do topo)", () => {
  beforeEach(() => {
    window.localStorage.removeItem("op_pm.projects.panels");
    listProjects.mockReset();
    listProjects.mockResolvedValue([makeProject()]);
  });

  it("esconde pesquisa, filtros e personalização até a pessoa os abrir e lembra a escolha", async () => {
    renderWithProviders(<ProjectsList />, { me: makeMe() });
    await screen.findByText(makeProject().name);

    expect(screen.queryByRole("searchbox", { name: "Pesquisar" })).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "PM" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Personalizar lista" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^Pesquisar/, pressed: false }));
    expect(screen.getByRole("searchbox", { name: "Pesquisar" })).toBeVisible();
    expect(screen.queryByRole("combobox", { name: "PM" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^Filtros/ }));
    expect(screen.getByRole("combobox", { name: "PM" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Personalizar" }));
    expect(screen.getByRole("button", { name: "Personalizar lista" })).toBeInTheDocument();
    expect(JSON.parse(window.localStorage.getItem("op_pm.projects.panels") ?? "{}")).toEqual({ search: true, filters: true, settings: true });
  });

  it("ordena os grupos de estado ao contrário quando escolhido nas preferências de visualização", async () => {
    window.localStorage.removeItem("op_pm.projects.status_order");
    window.localStorage.setItem("op_pm.projects.panels", JSON.stringify({ search: false, filters: false, settings: true }));
    getLifecycleStatuses.mockResolvedValue([
      { code: "on_hold_cliente", label: "On hold", flow_position: null },
      { code: "preparacao", label: "Preparação", flow_position: 1 },
      { code: "certificado_final", label: "Certificado final", flow_position: 5 },
    ]);
    listProjects.mockResolvedValue([
      makeProject({ id: "a", name: "Obra em preparação", lifecycle_status: "preparacao" }),
      makeProject({ id: "b", name: "Obra certificada", lifecycle_status: "certificado_final" }),
      makeProject({ id: "c", name: "Obra parada", lifecycle_status: "on_hold_cliente" }),
    ]);
    renderWithProviders(<ProjectsList />, { me: makeMe(), route: "/projects?estado=todos" });
    await screen.findByText("Obra certificada");
    const order = () => screen.getAllByRole("button", { name: /^(Recolher|Expandir) grupo/ }).map((b) => b.getAttribute("aria-label")?.replace(/^(Recolher|Expandir) grupo /, "").replace(/ \(.*$/, ""));
    expect(order()).toEqual(["On hold", "Preparação", "Certificado final"]);

    fireEvent.change(screen.getByLabelText("Ordem dos estados"), { target: { value: "desc" } });
    expect(order()).toEqual(["Certificado final", "Preparação", "On hold"]);
    expect(window.localStorage.getItem("op_pm.projects.status_order")).toBe("desc");
  });
});
