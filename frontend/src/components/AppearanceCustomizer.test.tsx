import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "../test/render";
import AppearanceCustomizer from "./AppearanceCustomizer";

const api = vi.hoisted(() => ({ apiPut: vi.fn(), apiDelete: vi.fn() }));
vi.mock("../api/client", async () => {
  const actual = await vi.importActual<typeof import("../api/client")>("../api/client");
  return { ...actual, ...api };
});

describe("Personalizar aparência", () => {
  beforeEach(() => {
    localStorage.clear();
    api.apiPut.mockResolvedValue({});
    api.apiDelete.mockResolvedValue(undefined);
  });
  afterEach(() => {
    const root = document.documentElement;
    delete root.dataset.font;
    delete root.dataset.layout;
    delete root.dataset.textSize;
    root.removeAttribute("style");
  });

  it("muda letra, estilo e cores e aplica logo", () => {
    renderWithProviders(<AppearanceCustomizer onClose={() => undefined} />);
    const dialog = screen.getByRole("dialog", { name: "Personalizar aparência" });
    fireEvent.click(within(dialog).getByRole("radio", { name: /Navegação no topo/ }));
    fireEvent.click(within(dialog).getByRole("radio", { name: /Manrope/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Grande" }));
    fireEvent.click(within(within(dialog).getByRole("radiogroup", { name: "Cor principal" })).getByRole("radio", { name: "Azul" }));
    fireEvent.click(
      within(within(dialog).getByRole("radiogroup", { name: "Cor de estrutura e contraste" })).getByRole("radio", { name: "Branco" })
    );
    const root = document.documentElement;
    expect(root.dataset.layout).toBe("topo");
    expect(root.dataset.font).toBe("manrope");
    expect(root.dataset.textSize).toBe("grande");
    expect(root.style.getPropertyValue("--brand-fill")).toBe("#1d4ed8");
    expect(root.style.getPropertyValue("--sidebar-bg")).toBe("#f4f4f5");
    expect(within(dialog).getByRole("radio", { name: /Manrope/ })).toHaveAttribute("aria-checked", "true");
  });

  it("uma cor clara de mais é ajustada e a pessoa é avisada", () => {
    renderWithProviders(<AppearanceCustomizer onClose={() => undefined} />);
    const dialog = screen.getByRole("dialog", { name: "Personalizar aparência" });
    fireEvent.change(within(dialog).getByLabelText("Outra cor", { selector: "#ac-cor-principal" }), { target: { value: "#ffd60a" } });
    expect(within(dialog).getByRole("status")).toHaveTextContent("Ajustámos ligeiramente o tom");
  });
});
