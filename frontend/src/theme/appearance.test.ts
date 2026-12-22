import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ apiGet: vi.fn(), apiPut: vi.fn(), apiDelete: vi.fn() }));
vi.mock("../api/client", async () => {
  const actual = await vi.importActual<typeof import("../api/client")>("../api/client");
  return { ...actual, ...api };
});

import {
  applyAppearance,
  contrast,
  currentAppearance,
  defaultAppearance,
  deriveColorTokens,
  endPreview,
  normalizeAppearance,
  previewAppearance,
  PRIMARY_PRESETS,
  saveAppearance,
  STRUCTURE_PRESETS,
  syncAppearanceFromServer,
  updateAppearance,
} from "./appearance";

const LIGHT_SURFACES = ["#ffffff", "#e4e7e5"];
const DARK_SURFACES = ["#131615", "#1c201e"];
const ALL_COLORS = [...PRIMARY_PRESETS.map((p) => p.color), "#ffd60a", "#a3e635", "#000000", "#ffffff", "#7dd3fc"];
const ALL_STRUCTURES = [...STRUCTURE_PRESETS.map((p) => p.color), "#ffd60a", "#000000", "#ffffff"];

describe("cores derivadas", () => {
  it.each(ALL_COLORS)("cor principal %s mantém texto legível nos dois modos", (color) => {
    const light = deriveColorTokens(color, null, "light").vars;
    for (const bg of LIGHT_SURFACES) expect(contrast(light["--brand-text"], bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(light["--brand-text"], light["--brand-soft"])).toBeGreaterThanOrEqual(4.5);
    expect(contrast(light["--on-brand"], light["--brand-fill"])).toBeGreaterThanOrEqual(4.5);
    const dark = deriveColorTokens(color, null, "dark").vars;
    for (const bg of DARK_SURFACES) expect(contrast(dark["--brand-text"], bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(dark["--on-brand"], dark["--brand-fill"])).toBeGreaterThanOrEqual(4.5);
  });

  it.each(ALL_STRUCTURES)("cor de estrutura %s dá menu e cabeçalhos legíveis", (color) => {
    for (const mode of ["light", "dark"] as const) {
      const vars = deriveColorTokens(null, color, mode).vars;
      expect(contrast(vars["--sidebar-text"], vars["--sidebar-bg"])).toBeGreaterThanOrEqual(4.5);
      expect(contrast(vars["--sidebar-active"], vars["--sidebar-bg"])).toBeGreaterThanOrEqual(4.5);
      expect(contrast(vars["--sidebar-accent"], vars["--sidebar-bg"])).toBeGreaterThanOrEqual(3);
    }
    const light = deriveColorTokens(null, color, "light").vars;
    expect(contrast(light["--table-head-text"], light["--table-head-bg"])).toBeGreaterThanOrEqual(4.5);
  });

  it("sem cores escolhidas não muda nada", () => {
    expect(deriveColorTokens(null, null, "light").vars).toEqual({});
  });
});

describe("aplicar e guardar", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    Object.values(api).forEach((fn) => fn.mockReset());
    api.apiPut.mockResolvedValue({});
    api.apiDelete.mockResolvedValue(undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    const root = document.documentElement;
    delete root.dataset.font;
    delete root.dataset.textSize;
    delete root.dataset.layout;
    delete root.dataset.palette;
    root.removeAttribute("style");
  });

  it("aplica letra, tamanho, formatação e cores ao documento", () => {
    applyAppearance({ ...currentAppearance(), font: "ibm_plex", text_size: "grande", layout: "compacta", primary_color: "#c2410c", structure_color: "#172554" });
    const root = document.documentElement;
    expect(root.dataset.font).toBe("ibm_plex");
    expect(root.dataset.textSize).toBe("grande");
    expect(root.dataset.layout).toBe("compacta");
    expect(root.style.getPropertyValue("--brand-fill")).toBe("#c2410c");
    expect(root.style.getPropertyValue("--sidebar-bg")).toBe("#172554");
    expect(JSON.parse(localStorage.getItem("op_pm_appearance_vars_v1") ?? "{}").dark["--sidebar-bg"]).toBeTruthy();
  });

  it("guarda no servidor depois de uma pequena espera", () => {
    updateAppearance({ font: "manrope" });
    updateAppearance({ text_size: "grande" });
    expect(api.apiPut).not.toHaveBeenCalled();
    vi.advanceTimersByTime(600);
    expect(api.apiPut).toHaveBeenCalledTimes(1);
    expect(api.apiPut).toHaveBeenCalledWith("/api/me/appearance", expect.objectContaining({ font: "manrope", text_size: "grande" }));
  });

  it("ao entrar aplica a aparência guardada na conta", async () => {
    api.apiGet.mockResolvedValue({ ...currentAppearance(), font: "public_sans", primary_color: "#1d4ed8", saved: true });
    await syncAppearanceFromServer();
    expect(document.documentElement.dataset.font).toBe("public_sans");
    expect(document.documentElement.style.getPropertyValue("--brand-fill")).toBe("#1d4ed8");
  });

  it("repor volta à predefinição e apaga no servidor", async () => {
    applyAppearance({ ...currentAppearance(), font: "manrope", primary_color: "#6d28d9" });
    await saveAppearance(defaultAppearance());
    expect(document.documentElement.dataset.font).toBeUndefined();
    expect(document.documentElement.style.getPropertyValue("--brand-fill")).toBe("");
    expect(api.apiDelete).toHaveBeenCalledWith("/api/me/appearance");
    expect(api.apiPut).not.toHaveBeenCalled();
  });

  it("a pré-visualização aplica sem guardar e cancelar desfaz tudo", () => {
    applyAppearance({ ...defaultAppearance(), font: "lato" });
    const before = JSON.stringify({ ...localStorage });
    const colors = defaultAppearance().colors;
    colors.light.page = "#fff7ed";
    previewAppearance({ ...defaultAppearance(), mode: "light", layout: "topo", palette: "areia", heading_font: "merriweather", colors });
    const root = document.documentElement;
    expect(root.style.getPropertyValue("--bg")).toBe("#fff7ed");
    expect(root.dataset).toMatchObject({ layout: "topo", palette: "areia", headingFont: "merriweather" });
    expect(currentAppearance().font).toBe("lato");
    expect(JSON.stringify({ ...localStorage })).toBe(before);

    endPreview();
    expect(root.style.getPropertyValue("--bg")).toBe("");
    expect(root.dataset.layout).toBeUndefined();
    expect(root.dataset.palette).toBeUndefined();
    expect(root.dataset.headingFont).toBeUndefined();
    expect(root.dataset.font).toBe("lato");
    vi.advanceTimersByTime(1000);
    expect(api.apiPut).not.toHaveBeenCalled();
  });

  it("se o servidor recusar, o erro chega à janela e nada fica guardado", async () => {
    api.apiPut.mockRejectedValue(new Error("sem rede"));
    await expect(saveAppearance({ ...defaultAppearance(), font: "inter" })).rejects.toThrow("sem rede");
    expect(currentAppearance().font).toBe("sistema");
  });

  it("num computador partilhado, a conta sem personalização não herda a da anterior", async () => {
    api.apiGet.mockResolvedValue({ ...defaultAppearance(), font: "poppins", saved: true });
    await syncAppearanceFromServer("pessoa-a");
    expect(document.documentElement.dataset.font).toBe("poppins");
    api.apiGet.mockResolvedValue({ ...defaultAppearance(), saved: false });
    await syncAppearanceFromServer("pessoa-b");
    expect(document.documentElement.dataset.font).toBeUndefined();
    expect(currentAppearance()).toEqual(defaultAppearance());
  });

  it("completa preferências guardadas antes de haver cores por elemento", () => {
    const old = { mode: "dark", palette: "verde", layout: "topo", font: "manrope", text_size: "normal", primary_color: "#1d4ed8", structure_color: null } as const;
    expect(normalizeAppearance(old)).toEqual({ ...defaultAppearance(), ...old });
  });
});
