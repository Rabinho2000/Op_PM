// Formatações da interface escolhidas em «Aparência»: Compacta e Navegação no topo.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeMe } from "../test/fixtures";
import { renderWithProviders } from "../test/render";
import { LAYOUT_STORAGE_KEY, readLayout, setLayout } from "../theme/theme";
import Layout from "./Layout";

const api = vi.hoisted(() => ({ listProjects: vi.fn(), getRequestsSummary: vi.fn() }));

vi.mock("../api/client", async () => {
  const actual = await vi.importActual<typeof import("../api/client")>("../api/client");
  return { ...actual, listProjects: api.listProjects };
});
vi.mock("../api/requests", async () => {
  const actual = await vi.importActual<typeof import("../api/requests")>("../api/requests");
  return { ...actual, getRequestsSummary: api.getRequestsSummary };
});

const CHEFE = () =>
  makeMe({ permissions: ["project.view_all", "task.view_all", "calendar.view", "inventory.view", "supplier.view", "app_credentials.view"] });

function renderLayout(route = "/projects") {
  return renderWithProviders(
    <Layout>
      <p>Conteúdo da página</p>
    </Layout>,
    { me: CHEFE(), route }
  );
}

describe("formatações da interface", () => {
  beforeEach(() => {
    localStorage.removeItem(LAYOUT_STORAGE_KEY);
    delete document.documentElement.dataset.layout;
    api.listProjects.mockResolvedValue([{ id: "p1", name: "Instalação Sintética Norte", client_name: null, address: null }]);
    api.getRequestsSummary.mockResolvedValue({ open: 0 });
  });
  afterEach(() => {
    localStorage.removeItem(LAYOUT_STORAGE_KEY);
    delete document.documentElement.dataset.layout;
  });

  it("guarda a escolha e marca o documento", () => {
    expect(readLayout()).toBe("atual");
    setLayout("topo");
    expect(readLayout()).toBe("topo");
    expect(document.documentElement.dataset.layout).toBe("topo");
    setLayout("atual");
    expect(document.documentElement.dataset.layout).toBeUndefined();
  });

  it("a formatação atual não mostra pesquisa nem barra no topo", () => {
    renderLayout();
    expect(screen.queryByRole("button", { name: /Pesquisa rápida/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Navegação principal no topo" })).not.toBeInTheDocument();
  });

  it("a Compacta agrupa o menu em secções e mostra o caminho", () => {
    localStorage.setItem(LAYOUT_STORAGE_KEY, "compacta");
    renderLayout("/projects");
    const nav = screen.getByRole("navigation", { name: "Navegação principal" });
    expect(within(nav).getByText("Projetos e obras")).toBeInTheDocument();
    expect(within(nav).getByText("Armazém")).toBeInTheDocument();
    expect(document.documentElement.dataset.layout).toBe("compacta");
    expect(screen.getByText("Projetos e obras", { selector: ".topbar__crumb" })).toBeInTheDocument();
  });

  it("a pesquisa rápida abre com Ctrl K e leva a um projeto", async () => {
    localStorage.setItem(LAYOUT_STORAGE_KEY, "compacta");
    renderLayout("/");
    act(() => {
      fireEvent.keyDown(document, { key: "k", ctrlKey: true });
    });
    const dialog = await screen.findByRole("dialog", { name: "Pesquisa rápida" });
    fireEvent.change(within(dialog).getByRole("combobox"), { target: { value: "norte" } });
    expect(await within(dialog).findByText("Instalação Sintética Norte")).toBeInTheDocument();
    fireEvent.change(within(dialog).getByRole("combobox"), { target: { value: "invent" } });
    expect(within(dialog).getByText("Inventário")).toBeInTheDocument();
    fireEvent.keyDown(within(dialog).getByRole("combobox"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Pesquisa rápida" })).not.toBeInTheDocument());
  });

  it("a Navegação no topo mostra as áreas principais e o resto em Mais", () => {
    localStorage.setItem(LAYOUT_STORAGE_KEY, "topo");
    renderLayout("/projects");
    const top = screen.getByRole("navigation", { name: "Navegação principal no topo" });
    expect(within(top).getByRole("link", { name: "Projetos" })).toHaveClass("active");
    expect(within(top).getByRole("link", { name: "Planeamento" })).toBeInTheDocument();
    fireEvent.click(within(top).getByText("Mais"));
    expect(within(top).getByRole("link", { name: /Fornecedores/ })).toBeInTheDocument();
    expect(within(top).getByRole("link", { name: /Credenciais/ })).toBeInTheDocument();
  });
});
