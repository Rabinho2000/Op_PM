import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyAppearance, currentAppearance, defaultAppearance } from "../theme/appearance";
import { renderWithProviders } from "../test/render";
import AppearanceCustomizer from "./AppearanceCustomizer";

const api = vi.hoisted(() => ({ apiPut: vi.fn(), apiDelete: vi.fn() }));
vi.mock("../api/client", async () => {
  const actual = await vi.importActual<typeof import("../api/client")>("../api/client");
  return { ...actual, ...api };
});

const root = document.documentElement;
const cssVar = (name: string) => root.style.getPropertyValue(name);

function open() {
  const onClose = vi.fn();
  const view = renderWithProviders(<AppearanceCustomizer onClose={onClose} />);
  const dialog = within(screen.getByRole("dialog", { name: "Personalizar aparência" }));
  return { dialog, onClose, ...view, tab: (name: string) => fireEvent.click(dialog.getByRole("tab", { name })) };
}

const hexOf = (dialog: ReturnType<typeof open>["dialog"], label: string) => dialog.getByLabelText(`${label}: código HEX`);

describe("Personalizar aparência", () => {
  beforeEach(() => {
    localStorage.clear();
    applyAppearance({ ...defaultAppearance(), mode: "light" });
    api.apiPut.mockReset().mockResolvedValue({});
    api.apiDelete.mockReset().mockResolvedValue(undefined);
  });
  afterEach(() => {
    applyAppearance(defaultAppearance());
    localStorage.clear();
  });

  it("mostra logo letra, estilo e cores em toda a app, mas só guarda com «Guardar»", async () => {
    const { dialog, onClose, tab } = open();
    expect(dialog.getByRole("button", { name: "Guardar" })).toBeDisabled();
    fireEvent.click(dialog.getByRole("radio", { name: /Navegação no topo/ }));
    tab("Letra");
    fireEvent.click(within(dialog.getByRole("radiogroup", { name: "Letra do texto geral" })).getByRole("radio", { name: /Lato/ }));
    fireEvent.click(within(dialog.getByRole("radiogroup", { name: "Letra dos títulos" })).getByRole("radio", { name: /Merriweather/ }));
    fireEvent.click(dialog.getByRole("button", { name: "Grande" }));
    tab("Cores");
    fireEvent.click(within(dialog.getByRole("radiogroup", { name: "Cor principal" })).getByRole("radio", { name: "Azul" }));
    fireEvent.click(within(dialog.getByRole("radiogroup", { name: "Cor de estrutura e contraste" })).getByRole("radio", { name: "Branco" }));

    expect(root.dataset).toMatchObject({ layout: "topo", font: "lato", headingFont: "merriweather", textSize: "grande" });
    expect(cssVar("--brand-fill")).toBe("#1d4ed8");
    expect(cssVar("--sidebar-bg")).toBe("#f4f4f5");
    expect(api.apiPut).not.toHaveBeenCalled();
    expect(currentAppearance().font).toBe("sistema");

    fireEvent.click(dialog.getByRole("button", { name: "Guardar" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(api.apiPut).toHaveBeenCalledTimes(1);
    expect(api.apiPut).toHaveBeenCalledWith(
      "/api/me/appearance",
      expect.objectContaining({ layout: "topo", font: "lato", heading_font: "merriweather", text_size: "grande", primary_color: "#1d4ed8", structure_color: "#f4f4f5" }),
    );
    expect(currentAppearance()).toMatchObject({ font: "lato", primary_color: "#1d4ed8" });
  });

  it("cada elemento tem a sua cor, por seletor ou HEX, e cancelar desfaz", () => {
    const { dialog, onClose, unmount, tab } = open();
    tab("Cores");
    fireEvent.change(dialog.getByLabelText("Barra lateral: escolher cor"), { target: { value: "#4c0519" } });
    fireEvent.change(hexOf(dialog, "Fundo geral"), { target: { value: "FFF7ED" } });
    expect(cssVar("--nav-bg")).toBe("#4c0519");
    expect(cssVar("--bg")).toBe("#fff7ed");

    fireEvent.change(hexOf(dialog, "Cartões"), { target: { value: "azul" } });
    expect(dialog.getByRole("alert")).toHaveTextContent("#1e7a4b");
    expect(cssVar("--surface")).toBe("");

    fireEvent.click(dialog.getByRole("button", { name: "Barra lateral: repor" }));
    expect(cssVar("--nav-bg")).toBe("");

    fireEvent.click(dialog.getByRole("button", { name: "Cancelar" }));
    expect(onClose).toHaveBeenCalled();
    unmount();
    expect(cssVar("--bg")).toBe("");
    expect(api.apiPut).not.toHaveBeenCalled();
  });

  it("claro e escuro têm cores separadas, sem mudar o modo preferido", async () => {
    const { dialog, onClose, tab } = open();
    tab("Cores");
    fireEvent.change(hexOf(dialog, "Botões principais"), { target: { value: "#b91c1c" } });
    fireEvent.click(dialog.getByRole("button", { name: "Copiar para o modo escuro" }));
    fireEvent.click(dialog.getByRole("button", { name: "Modo escuro" }));
    expect(root.dataset.theme).toBe("dark");
    expect(hexOf(dialog, "Botões principais")).toHaveValue("#b91c1c");
    fireEvent.change(hexOf(dialog, "Botões principais"), { target: { value: "#0f766e" } });
    expect(cssVar("--btn-primary-bg")).toBe("#0f766e");
    fireEvent.click(dialog.getByRole("button", { name: "Guardar" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const [, body] = api.apiPut.mock.calls[0];
    expect(body).toMatchObject({ mode: "light", colors: { light: { button: "#b91c1c" }, dark: { button: "#0f766e" } } });
    expect(root.dataset.theme).toBe("light");
    expect(cssVar("--btn-primary-bg")).toBe("#b91c1c");
  });

  it("avisa quando uma cor teve de ser ajustada para se ler", () => {
    const { dialog, tab } = open();
    tab("Cores");
    fireEvent.change(dialog.getByLabelText("Outra cor principal: escolher cor"), { target: { value: "#ffd60a" } });
    expect(dialog.getByRole("status")).toHaveTextContent("Ajustámos ligeiramente o tom");
    fireEvent.change(hexOf(dialog, "Texto principal"), { target: { value: "#ffff00" } });
    expect(dialog.getByText("Tom ajustado para o texto continuar fácil de ler.")).toBeInTheDocument();
  });

  it("cria um tema próprio a partir de um existente, usa-o e apaga-o", async () => {
    const { dialog, onClose, tab } = open();
    fireEvent.click(dialog.getByRole("radio", { name: "Ardósia azul" }));
    tab("Cores");
    fireEvent.change(hexOf(dialog, "Cartões"), { target: { value: "#fff7ed" } });
    tab("Tema");
    fireEvent.change(dialog.getByLabelText("Nome do tema"), { target: { value: "Obra" } });
    fireEvent.click(dialog.getByRole("button", { name: "Criar tema" }));
    expect(dialog.getByText("Obra")).toBeInTheDocument();

    // Volta ao original: o tema fica, e pode voltar a ser usado.
    fireEvent.click(dialog.getByRole("button", { name: "Repor predefinição" }));
    expect(cssVar("--surface")).toBe("");
    fireEvent.click(dialog.getByRole("button", { name: "Usar o tema Obra" }));
    expect(cssVar("--surface")).toBe("#fff7ed");
    expect(root.dataset.palette).toBe("ardosia");
    fireEvent.click(dialog.getByRole("button", { name: "Guardar" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(api.apiPut.mock.calls[0][1].custom_themes).toEqual([
      expect.objectContaining({ id: "tema-1", name: "Obra", palette: "ardosia", colors: expect.objectContaining({ light: expect.objectContaining({ card: "#fff7ed" }) }) }),
    ]);
    fireEvent.click(dialog.getByRole("button", { name: "Apagar o tema Obra" }));
    expect(dialog.queryByRole("button", { name: "Usar o tema Obra" })).not.toBeInTheDocument();
  });

  it("Escape com alterações pergunta antes de as perder", () => {
    const { dialog, onClose } = open();
    fireEvent.click(dialog.getByRole("radio", { name: "Areia e carvão" }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    expect(dialog.getByRole("alert")).toHaveTextContent("alterações por guardar");
    fireEvent.click(dialog.getByRole("button", { name: "Sair sem guardar" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("se não conseguir guardar, diz porquê e mantém as escolhas", async () => {
    api.apiPut.mockRejectedValue(new Error("falha"));
    const { dialog, onClose } = open();
    fireEvent.click(dialog.getByRole("radio", { name: "Areia e carvão" }));
    await act(async () => {
      fireEvent.click(dialog.getByRole("button", { name: "Guardar" }));
    });
    expect(dialog.getByRole("alert")).toHaveTextContent("Não foi possível guardar");
    expect(onClose).not.toHaveBeenCalled();
    expect(dialog.getByRole("radio", { name: "Areia e carvão" })).toHaveAttribute("aria-checked", "true");
    expect(dialog.getByRole("button", { name: "Guardar" })).toBeEnabled();
  });
});
