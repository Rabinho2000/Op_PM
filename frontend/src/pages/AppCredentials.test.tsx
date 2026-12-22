import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppCredential } from "../api/client";
import { REVEAL_TTL_MS } from "../components/ProjectLicensingPanel";
import { makeMe } from "../test/fixtures";
import { renderWithProviders } from "../test/render";
import AppCredentials from "./AppCredentials";

const api = vi.hoisted(() => ({
  listAppCredentials: vi.fn(),
  createAppCredential: vi.fn(),
  updateAppCredential: vi.fn(),
  deleteAppCredential: vi.fn(),
  revealAppCredential: vi.fn(),
  getAppCredentialHistory: vi.fn(),
}));

vi.mock("../api/client", async () => {
  const actual = await vi.importActual<typeof import("../api/client")>("../api/client");
  return { ...actual, ...api };
});

function make(overrides: Partial<AppCredential> = {}): AppCredential {
  return {
    id: "c-1",
    name: "Portal Sintético",
    url: "https://portal.example.invalid/login",
    username: "operacoes",
    email: null,
    notes: "Conta partilhada",
    has_password: true,
    updated_at: "2026-11-27T10:00:00Z",
    updated_by_name: "Chefe Sintético",
    ...overrides,
  };
}

const manager = () => makeMe({ permissions: ["app_credentials.view", "app_credentials.edit", "app_credentials.reveal"] });
const pm = () => makeMe({ permissions: ["app_credentials.view", "app_credentials.reveal"] });
const viewer = () => makeMe({ permissions: ["app_credentials.view"] });

describe("AppCredentials", () => {
  beforeEach(() => {
    Object.values(api).forEach((fn) => fn.mockReset());
    api.listAppCredentials.mockResolvedValue([make(), make({ id: "c-2", name: "Armazém Online", url: null, has_password: false })]);
  });
  afterEach(() => vi.useRealTimers());

  it("lista as aplicações sem mostrar passwords e abre o endereço noutra aba", async () => {
    renderWithProviders(<AppCredentials />, { me: pm() });
    expect(await screen.findByRole("heading", { name: "Portal Sintético" })).toBeInTheDocument();
    const link = screen.getByRole("link", { name: /portal\.example\.invalid/ });
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.getByText("Sem palavra-passe")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Nova credencial/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Editar/ })).not.toBeInTheDocument();
  });

  it("pesquisa por nome, utilizador ou endereço", async () => {
    renderWithProviders(<AppCredentials />, { me: pm() });
    await screen.findByRole("heading", { name: "Portal Sintético" });
    fireEvent.change(screen.getByRole("searchbox", { name: "Pesquisar credenciais" }), { target: { value: "armaz" } });
    expect(screen.queryByRole("heading", { name: "Portal Sintético" })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Armazém Online" })).toBeInTheDocument();
  });

  it("ver a password mostra-a só a pedido e esconde-a ao fim do tempo", async () => {
    api.revealAppCredential.mockResolvedValue({ id: "c-1", password: "Segredo-123" });
    renderWithProviders(<AppCredentials />, { me: pm() });
    await screen.findByRole("heading", { name: "Portal Sintético" });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(screen.getByRole("button", { name: /Ver/ }));
    const region = await screen.findByRole("region", { name: "Palavra-passe de Portal Sintético" });
    expect(api.revealAppCredential).toHaveBeenCalledWith("c-1");
    expect(within(region).queryByText("Segredo-123")).not.toBeInTheDocument();
    fireEvent.click(within(region).getByRole("button", { name: "Mostrar" }));
    expect(within(region).getByText("Segredo-123")).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(REVEAL_TTL_MS + 10);
    });
    expect(screen.queryByText("Segredo-123")).not.toBeInTheDocument();
  });

  it("sem permissão para ver passwords não aparece o botão Ver", async () => {
    renderWithProviders(<AppCredentials />, { me: viewer() });
    await screen.findByRole("heading", { name: "Portal Sintético" });
    expect(screen.queryByRole("button", { name: /Ver/ })).not.toBeInTheDocument();
  });

  it("cria uma credencial nova com password", async () => {
    api.createAppCredential.mockResolvedValue(make({ id: "c-3", name: "Banco Sintético", url: null }));
    renderWithProviders(<AppCredentials />, { me: manager() });
    await screen.findByRole("heading", { name: "Portal Sintético" });
    fireEvent.click(screen.getByRole("button", { name: /Nova credencial/ }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Aplicação *"), { target: { value: "Banco Sintético" } });
    fireEvent.change(within(dialog).getByLabelText("Utilizador"), { target: { value: "empresa" } });
    fireEvent.change(within(dialog).getByLabelText("Palavra-passe"), { target: { value: "Nova-456" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Guardar" }));
    await waitFor(() =>
      expect(api.createAppCredential).toHaveBeenCalledWith({
        name: "Banco Sintético",
        url: null,
        username: "empresa",
        email: null,
        notes: null,
        password: "Nova-456",
      })
    );
    expect(await screen.findByRole("heading", { name: "Banco Sintético" })).toBeInTheDocument();
  });

  it("editar sem escrever password mantém a atual; remover pede confirmação", async () => {
    api.updateAppCredential.mockResolvedValue(make({ username: "outro" }));
    api.deleteAppCredential.mockResolvedValue(undefined);
    renderWithProviders(<AppCredentials />, { me: manager() });
    await screen.findByRole("heading", { name: "Portal Sintético" });
    fireEvent.click(screen.getByRole("button", { name: "Editar Portal Sintético" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByLabelText("Palavra-passe")).toHaveAttribute("placeholder", "Deixe vazio para manter a atual");
    fireEvent.change(within(dialog).getByLabelText("Utilizador"), { target: { value: "outro" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Guardar" }));
    await waitFor(() => expect(api.updateAppCredential).toHaveBeenCalled());
    expect(api.updateAppCredential.mock.calls[0][1]).not.toHaveProperty("password");

    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    fireEvent.click(await screen.findByRole("button", { name: "Remover Portal Sintético" }));
    await waitFor(() => expect(api.deleteAppCredential).toHaveBeenCalledWith("c-1"));
    expect(confirm).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Portal Sintético" })).not.toBeInTheDocument());
  });
});
