// Personalização avançada da aparência (por pessoa, guardada no servidor).
//
// A pessoa escolhe modo, paleta base, formatação, tipo de letra, tamanho do
// texto, uma cor principal (ações, links, seleção) e uma cor de estrutura
// (menu lateral, barra do topo, cabeçalhos de tabelas). A partir das duas
// cores calculamos os tons que a app usa, sempre com contraste WCAG AA:
// se uma cor não dá leitura suficiente, é escurecida/clareada o mínimo
// necessário. Os tons ficam em cache local para o primeiro paint
// (public/theme-bootstrap.js) e são aplicados como variáveis CSS no <html>.
import { apiDelete, apiGet, apiPut } from "../api/client";
import {
  getThemeState,
  LayoutId,
  PaletteId,
  readLayout,
  readPalette,
  setLayout,
  setPalette,
  setPreference,
  subscribeTheme,
  ThemePreference,
} from "./theme";

export type FontId = "sistema" | "public_sans" | "ibm_plex" | "manrope";
export type TextSize = "normal" | "grande";

export interface AppearanceSettings {
  mode: ThemePreference;
  palette: PaletteId;
  layout: LayoutId;
  font: FontId;
  text_size: TextSize;
  primary_color: string | null;
  structure_color: string | null;
}

export const FONTS: { id: FontId; label: string; family: string }[] = [
  { id: "sistema", label: "Do sistema", family: "-apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif" },
  { id: "public_sans", label: "Public Sans", family: "'Public Sans', sans-serif" },
  { id: "ibm_plex", label: "IBM Plex Sans", family: "'IBM Plex Sans', sans-serif" },
  { id: "manrope", label: "Manrope", family: "Manrope, sans-serif" },
];

export const PRIMARY_PRESETS: { label: string; color: string }[] = [
  { label: "Verde Solcor", color: "#1e7a4b" },
  { label: "Petróleo", color: "#0f766e" },
  { label: "Azul", color: "#1d4ed8" },
  { label: "Roxo", color: "#6d28d9" },
  { label: "Laranja", color: "#c2410c" },
  { label: "Vermelho", color: "#b91c1c" },
  { label: "Grafite", color: "#374151" },
];

export const STRUCTURE_PRESETS: { label: string; color: string }[] = [
  { label: "Verde-escuro", color: "#0f3a25" },
  { label: "Carvão", color: "#1f2937" },
  { label: "Azul-noite", color: "#172554" },
  { label: "Ardósia", color: "#334155" },
  { label: "Bordeaux", color: "#4c0519" },
  { label: "Areia", color: "#e7e1d3" },
  { label: "Branco", color: "#f4f4f5" },
];

const SETTINGS_KEY = "op_pm_appearance_v1";
const VARS_KEY = "op_pm_appearance_vars_v1";

// --- Cores -------------------------------------------------------------------

type Rgb = [number, number, number];

export function hexToRgb(hex: string): Rgb {
  const value = hex.replace("#", "");
  return [0, 2, 4].map((i) => parseInt(value.slice(i, i + 2), 16)) as Rgb;
}

export function rgbToHex([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((c) => Math.round(Math.min(255, Math.max(0, c))).toString(16).padStart(2, "0")).join("")}`;
}

export function mix(a: string, b: string, amountOfB: number): string {
  const ca = hexToRgb(a);
  const cb = hexToRgb(b);
  return rgbToHex(ca.map((c, i) => c + (cb[i] - c) * amountOfB) as Rgb);
}

export function luminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Aproxima `color` de `toward` (preto/branco) até ter `ratio` contra todos os fundos. */
function adjustUntil(color: string, backgrounds: string[], ratio: number, toward: string): string {
  let current = color;
  for (let step = 0; step <= 25; step += 1) {
    if (backgrounds.every((bg) => contrast(current, bg) >= ratio)) return current;
    current = mix(color, toward, Math.min(1, (step + 1) * 0.04));
  }
  return current;
}

const WHITE = "#ffffff";
const INK = "#111614";
const rgba = (hex: string, alpha: number) => {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
};

/** Tons derivados da cor principal e da cor de estrutura para um modo. */
export function deriveColorTokens(
  primary: string | null,
  structure: string | null,
  mode: "light" | "dark",
): { vars: Record<string, string>; adjusted: boolean } {
  const vars: Record<string, string> = {};
  let adjusted = false;
  const lightBackgrounds = [WHITE, "#e4e7e5"];
  const darkBackgrounds = ["#131615", "#1c201e"];

  if (primary) {
    if (mode === "light") {
      const onWhite = contrast(WHITE, primary) >= 4.5;
      const fill = onWhite || contrast(INK, primary) >= 4.5 ? primary : adjustUntil(primary, [WHITE], 4.5, "#000000");
      const onFill = contrast(WHITE, fill) >= 4.5 ? WHITE : INK;
      const text = adjustUntil(primary, lightBackgrounds, 4.5, "#000000");
      const soft = mix(primary, WHITE, 0.88);
      const softText = adjustUntil(text, [soft], 4.5, "#000000");
      adjusted = text !== primary || fill !== primary;
      Object.assign(vars, {
        "--brand": text,
        "--brand-identity": primary,
        "--brand-fill": fill,
        "--brand-fill-strong": mix(fill, "#000000", 0.18),
        "--brand-strong": softText,
        "--brand-text": softText,
        "--brand-soft": soft,
        "--link": softText,
        "--link-hover": mix(softText, "#000000", 0.2),
        "--focus-color": text,
        "--selection": mix(primary, WHITE, 0.75),
        "--on-brand": onFill,
      });
    } else {
      const fill = contrast(WHITE, primary) >= 4.5 ? primary : adjustUntil(primary, [WHITE], 4.5, "#000000");
      const text = adjustUntil(primary, darkBackgrounds, 4.5, WHITE);
      const soft = mix(primary, "#131615", 0.78);
      const softText = adjustUntil(text, [soft], 4.5, WHITE);
      adjusted = text !== primary;
      Object.assign(vars, {
        "--brand": softText,
        "--brand-identity": primary,
        "--brand-fill": fill,
        "--brand-fill-strong": mix(fill, "#000000", 0.2),
        "--brand-strong": softText,
        "--brand-text": softText,
        "--brand-soft": soft,
        "--link": softText,
        "--link-hover": mix(softText, WHITE, 0.25),
        "--focus-color": softText,
        "--selection": mix(primary, "#131615", 0.6),
        "--on-brand": WHITE,
      });
    }
  }

  if (structure) {
    const bg = mode === "light" ? structure : luminance(structure) > 0.2 ? mix(structure, "#000000", 0.82) : mix(structure, "#000000", 0.45);
    const darkStructure = luminance(bg) < 0.18;
    const strong = darkStructure ? WHITE : INK;
    const soft = adjustUntil(mix(strong, bg, 0.25), [bg], 4.5, strong);
    const accentBase = primary ?? (darkStructure ? "#8fdcb0" : "#1e7a4b");
    const accent = adjustUntil(accentBase, [bg], 3, darkStructure ? WHITE : "#000000");
    Object.assign(vars, {
      "--sidebar-bg": bg,
      "--sidebar-bg-2": mix(bg, darkStructure ? "#000000" : WHITE, 0.12),
      "--sidebar-text": soft,
      "--sidebar-active": strong,
      "--sidebar-active-bg": rgba(strong, darkStructure ? 0.14 : 0.08),
      "--sidebar-hover-bg": rgba(strong, darkStructure ? 0.08 : 0.05),
      "--sidebar-divider": rgba(strong, 0.12),
      "--sidebar-divider-strong": rgba(strong, 0.2),
      "--sidebar-accent": accent,
      "--sidebar-focus": `0 0 0 3px ${accent}`,
      "--topbar-accent": bg,
      "--login-hero-start": bg,
      "--login-hero-text": soft,
      "--login-hero-heading": strong,
      "--login-hero-muted": soft,
      "--login-hero-item": soft,
      "--login-hero-icon": accent,
    });
    if (mode === "light") {
      vars["--table-head-bg"] = bg;
      vars["--table-head-text"] = strong;
    }
  }
  return { vars, adjusted };
}

// --- Estado e aplicação ---------------------------------------------------------

const DEFAULTS: Omit<AppearanceSettings, "mode" | "palette" | "layout"> = {
  font: "sistema",
  text_size: "normal",
  primary_color: null,
  structure_color: null,
};

function readExtras(): typeof DEFAULTS {
  try {
    const raw = window.localStorage.getItem(SETTINGS_KEY);
    return raw ? { ...DEFAULTS, ...JSON.parse(raw) } : { ...DEFAULTS };
  } catch {
    return { ...DEFAULTS };
  }
}

export function currentAppearance(): AppearanceSettings {
  return { mode: getThemeState().preference, palette: readPalette(), layout: readLayout(), ...readExtras() };
}

let appliedVarNames: string[] = [];

function applyVars(vars: Record<string, string>) {
  const root = document.documentElement;
  for (const name of appliedVarNames) if (!(name in vars)) root.style.removeProperty(name);
  for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value);
  appliedVarNames = Object.keys(vars);
}

function applyColors(settings: AppearanceSettings) {
  const light = deriveColorTokens(settings.primary_color, settings.structure_color, "light").vars;
  const dark = deriveColorTokens(settings.primary_color, settings.structure_color, "dark").vars;
  try {
    if (Object.keys(light).length || Object.keys(dark).length) window.localStorage.setItem(VARS_KEY, JSON.stringify({ light, dark }));
    else window.localStorage.removeItem(VARS_KEY);
  } catch {
    // Sem armazenamento local: as cores aplicam-se só nesta visita.
  }
  applyVars(getThemeState().effective === "dark" ? dark : light);
}

let themeSubscribed = false;

/** Aplica tudo de uma vez (e guarda em cache local para o próximo arranque). */
export function applyAppearance(settings: AppearanceSettings): void {
  if (typeof document === "undefined") return;
  if (settings.mode !== getThemeState().preference) setPreference(settings.mode);
  if (settings.palette !== readPalette()) setPalette(settings.palette);
  if (settings.layout !== readLayout()) setLayout(settings.layout);
  const root = document.documentElement;
  if (settings.font === "sistema") delete root.dataset.font;
  else root.dataset.font = settings.font;
  if (settings.text_size === "grande") root.dataset.textSize = "grande";
  else delete root.dataset.textSize;
  try {
    const { font, text_size, primary_color, structure_color } = settings;
    window.localStorage.setItem(SETTINGS_KEY, JSON.stringify({ font, text_size, primary_color, structure_color }));
  } catch {
    // ignorado
  }
  applyColors(settings);
  if (!themeSubscribed) {
    themeSubscribed = true;
    // Ao mudar de claro para escuro, os tons derivados mudam também.
    subscribeTheme(() => applyColors(currentAppearance()));
  }
}

let saveTimer: number | undefined;

/** Muda parte da aparência, aplica já e guarda no servidor (com pequena espera). */
export function updateAppearance(patch: Partial<AppearanceSettings>): AppearanceSettings {
  const next = { ...currentAppearance(), ...patch };
  applyAppearance(next);
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    void apiPut("/api/me/appearance", next).catch(() => undefined);
  }, 500);
  return next;
}

export async function resetAppearance(): Promise<AppearanceSettings> {
  const defaults: AppearanceSettings = { mode: "system", palette: "floresta", layout: "atual", ...DEFAULTS };
  applyAppearance(defaults);
  try {
    window.localStorage.removeItem(SETTINGS_KEY);
    window.localStorage.removeItem(VARS_KEY);
  } catch {
    // ignorado
  }
  await apiDelete("/api/me/appearance").catch(() => undefined);
  return defaults;
}

/** Ao entrar: se a pessoa tem aparência guardada no servidor, aplica-a. */
export async function syncAppearanceFromServer(): Promise<void> {
  try {
    const remote = await apiGet<AppearanceSettings & { saved: boolean }>("/api/me/appearance");
    if (!remote.saved) return;
    const { saved: _saved, ...settings } = remote;
    void _saved;
    applyAppearance(settings);
  } catch {
    // Sem servidor: fica a aparência em cache local.
  }
}

/** Aplica a cache local ao arrancar a app (complementa o theme-bootstrap.js). */
export function initAppearance(): void {
  if (typeof window === "undefined") return;
  const settings = currentAppearance();
  if (settings.font !== "sistema" || settings.text_size !== "normal" || settings.primary_color || settings.structure_color) {
    applyAppearance(settings);
  }
}
