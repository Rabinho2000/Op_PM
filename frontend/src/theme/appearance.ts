// Personalização avançada da aparência (por pessoa, guardada no servidor).
//
// A pessoa escolhe modo, paleta base, formatação, tipos de letra, tamanho do
// texto, uma cor principal, uma cor de estrutura e, se quiser, a cor de cada
// elemento (theme/elements.ts), à parte para o modo claro e o escuro. A partir
// daí calculamos os tons que a app usa, sempre com contraste WCAG AA. Os tons
// ficam em cache local para o primeiro paint (public/theme-bootstrap.js) e são
// aplicados como variáveis CSS no <html>.
//
// A janela «Personalizar aparência» trabalha num rascunho: `previewAppearance`
// aplica sem guardar, `saveAppearance` grava na conta e `endPreview` desfaz.
import { apiDelete, apiGet, apiPut } from "../api/client";
import { adjustUntil, contrast, hexToRgb, INK, luminance, mix, readableOn, rgba, rgbToHex, WHITE } from "./color";
import { deriveElementTokens, ElementKey, emptyModeColors, ModeColors } from "./elements";
import {
  applyLayout,
  applyPalette,
  getThemeState,
  LayoutId,
  PaletteId,
  previewLayout,
  previewPreference,
  readLayout,
  readPalette,
  readPreference,
  setLayout,
  setPalette,
  setPreference,
  subscribeTheme,
  ThemePreference,
} from "./theme";

export { contrast, hexToRgb, luminance, mix, rgbToHex };

const SANS_FALLBACK = "-apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif";

export const FONTS = [
  { id: "sistema", label: "Do sistema", kind: "sans", family: SANS_FALLBACK },
  { id: "public_sans", label: "Public Sans", kind: "sans", family: `'Public Sans', ${SANS_FALLBACK}` },
  { id: "ibm_plex", label: "IBM Plex Sans", kind: "sans", family: `'IBM Plex Sans', ${SANS_FALLBACK}` },
  { id: "manrope", label: "Manrope", kind: "sans", family: `Manrope, ${SANS_FALLBACK}` },
  { id: "inter", label: "Inter", kind: "sans", family: `Inter, ${SANS_FALLBACK}` },
  { id: "roboto", label: "Roboto", kind: "sans", family: `Roboto, ${SANS_FALLBACK}` },
  { id: "open_sans", label: "Open Sans", kind: "sans", family: `'Open Sans', ${SANS_FALLBACK}` },
  { id: "lato", label: "Lato", kind: "sans", family: `Lato, ${SANS_FALLBACK}` },
  { id: "source_sans", label: "Source Sans 3", kind: "sans", family: `'Source Sans 3', ${SANS_FALLBACK}` },
  { id: "nunito_sans", label: "Nunito Sans", kind: "sans", family: `'Nunito Sans', ${SANS_FALLBACK}` },
  { id: "work_sans", label: "Work Sans", kind: "sans", family: `'Work Sans', ${SANS_FALLBACK}` },
  { id: "dm_sans", label: "DM Sans", kind: "sans", family: `'DM Sans', ${SANS_FALLBACK}` },
  { id: "montserrat", label: "Montserrat", kind: "sans", family: `Montserrat, ${SANS_FALLBACK}` },
  { id: "poppins", label: "Poppins", kind: "sans", family: `Poppins, ${SANS_FALLBACK}` },
  { id: "archivo", label: "Archivo", kind: "sans", family: `Archivo, ${SANS_FALLBACK}` },
  { id: "merriweather", label: "Merriweather", kind: "serif", family: "Merriweather, Georgia, 'Times New Roman', serif" },
  { id: "source_serif", label: "Source Serif 4", kind: "serif", family: "'Source Serif 4', Georgia, 'Times New Roman', serif" },
] as const;

export type FontId = (typeof FONTS)[number]["id"];
export type HeadingFontId = FontId | "igual";
export type TextSize = "normal" | "grande";

/** O que um tema guarda: paleta base, cores e tipos de letra. */
export interface ThemeStyle {
  palette: PaletteId;
  font: FontId;
  heading_font: HeadingFontId;
  primary_color: string | null;
  structure_color: string | null;
  colors: ModeColors;
}

export interface CustomTheme extends ThemeStyle {
  id: string;
  name: string;
}

export interface AppearanceSettings extends ThemeStyle {
  mode: ThemePreference;
  layout: LayoutId;
  text_size: TextSize;
  custom_themes: CustomTheme[];
}

export const MAX_CUSTOM_THEMES = 12;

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
    const strong = readableOn(bg);
    const darkStructure = strong === WHITE;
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

/** Todas as variáveis de um estilo, para um modo. */
export function deriveThemeTokens(
  style: ThemeStyle,
  mode: "light" | "dark",
  layout: LayoutId = "atual",
): { vars: Record<string, string>; sharedAdjusted: boolean; adjusted: ElementKey[] } {
  const shared = deriveColorTokens(style.primary_color, style.structure_color, mode);
  const elements = deriveElementTokens(style.colors[mode], { palette: style.palette, layout, mode, shared: shared.vars });
  return { vars: { ...shared.vars, ...elements.vars }, sharedAdjusted: shared.adjusted, adjusted: elements.adjusted };
}

// --- Estado e aplicação ---------------------------------------------------------

/** Predefinição da app. Função para ninguém partilhar (e alterar) o mesmo objeto. */
export function defaultAppearance(): AppearanceSettings {
  return {
    mode: "system",
    palette: "floresta",
    layout: "atual",
    font: "sistema",
    heading_font: "igual",
    text_size: "normal",
    primary_color: null,
    structure_color: null,
    colors: emptyModeColors(),
    custom_themes: [],
  };
}

/** Completa valores antigos ou parciais (cache local, servidor anterior). */
export function normalizeAppearance(value: Partial<AppearanceSettings>): AppearanceSettings {
  const defaults = defaultAppearance();
  const colors = (source?: Partial<ModeColors>): ModeColors => ({
    light: { ...defaults.colors.light, ...source?.light },
    dark: { ...defaults.colors.dark, ...source?.dark },
  });
  return {
    ...defaults,
    ...value,
    colors: colors(value.colors),
    custom_themes: (value.custom_themes ?? []).map((theme) => ({ ...theme, colors: colors(theme.colors) })),
  };
}

export function themeStyleOf(source: ThemeStyle): ThemeStyle {
  const { palette, font, heading_font, primary_color, structure_color, colors } = source;
  return { palette, font, heading_font, primary_color, structure_color, colors };
}

export function sameAppearance<T extends ThemeStyle>(a: T, b: T): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function readExtras(): Partial<AppearanceSettings> {
  try {
    const raw = window.localStorage.getItem(SETTINGS_KEY);
    return raw ? (JSON.parse(raw) as Partial<AppearanceSettings>) : {};
  } catch {
    return {};
  }
}

/** A aparência guardada (nunca o rascunho em pré-visualização). */
export function currentAppearance(): AppearanceSettings {
  return normalizeAppearance({ ...readExtras(), mode: readPreference(), palette: readPalette(), layout: readLayout() });
}

let appliedVarNames: string[] = [];
// Rascunho aberto na janela de personalização; `null` fora dela.
let draft: AppearanceSettings | null = null;

function applyVars(vars: Record<string, string>) {
  const root = document.documentElement;
  for (const name of appliedVarNames) if (!(name in vars)) root.style.removeProperty(name);
  for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value);
  appliedVarNames = Object.keys(vars);
}

function applyColors(settings: AppearanceSettings, persist: boolean) {
  const light = deriveThemeTokens(settings, "light", settings.layout).vars;
  const dark = deriveThemeTokens(settings, "dark", settings.layout).vars;
  if (persist) {
    try {
      if (Object.keys(light).length || Object.keys(dark).length) window.localStorage.setItem(VARS_KEY, JSON.stringify({ light, dark }));
      else window.localStorage.removeItem(VARS_KEY);
    } catch {
      // Sem armazenamento local: as cores aplicam-se só nesta visita.
    }
  }
  applyVars(getThemeState().effective === "dark" ? dark : light);
}

function applyTypography(settings: AppearanceSettings) {
  const root = document.documentElement;
  if (settings.font === "sistema") delete root.dataset.font;
  else root.dataset.font = settings.font;
  if (settings.heading_font === "igual") delete root.dataset.headingFont;
  else root.dataset.headingFont = settings.heading_font;
  if (settings.text_size === "grande") root.dataset.textSize = "grande";
  else delete root.dataset.textSize;
}

let themeSubscribed = false;

function followThemeChanges() {
  if (themeSubscribed) return;
  themeSubscribed = true;
  // Ao mudar de claro para escuro, os tons derivados mudam também.
  subscribeTheme(() => applyColors(draft ?? currentAppearance(), draft === null));
}

/** Aplica tudo de uma vez (e guarda em cache local para o próximo arranque). */
export function applyAppearance(settings: AppearanceSettings): void {
  if (typeof document === "undefined") return;
  draft = null;
  previewLayout(null);
  // Primeiro a cache: quem ouve a mudança de modo já lê os valores novos.
  try {
    const { mode: _mode, palette: _palette, layout: _layout, ...extras } = settings;
    void [_mode, _palette, _layout];
    window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(extras));
  } catch {
    // ignorado
  }
  if (settings.mode !== readPreference() || settings.mode !== getThemeState().preference) setPreference(settings.mode);
  if (settings.palette !== readPalette()) setPalette(settings.palette);
  else applyPalette(settings.palette);
  if (settings.layout !== readLayout()) setLayout(settings.layout);
  else applyLayout(settings.layout);
  applyTypography(settings);
  applyColors(settings, true);
  followThemeChanges();
}

/** Mostra um rascunho em toda a app sem o guardar (nem no browser). */
export function previewAppearance(settings: AppearanceSettings): void {
  draft = settings;
  previewPreference(settings.mode);
  applyPalette(settings.palette);
  previewLayout(settings.layout);
  applyTypography(settings);
  applyColors(settings, false);
  followThemeChanges();
}

/** Cancela a pré-visualização: volta à aparência guardada. */
export function endPreview(): void {
  if (draft === null) return;
  applyAppearance(currentAppearance());
}

// De quem é a aparência em cache neste browser. Só se regista depois de
// guardada na conta: preferências antigas, só locais, ficam como estavam.
const OWNER_KEY = "op_pm_appearance_owner_v1";
let account: string | null = null;

function rememberOwner(owner: string | null) {
  try {
    if (owner) window.localStorage.setItem(OWNER_KEY, owner);
    else window.localStorage.removeItem(OWNER_KEY);
  } catch {
    // ignorado
  }
}

let saveTimer: number | undefined;

/** Grava na conta e só depois aplica; se falhar, o erro chega a quem chamou. */
export async function saveAppearance(settings: AppearanceSettings): Promise<void> {
  window.clearTimeout(saveTimer);
  if (sameAppearance(normalizeAppearance(settings), defaultAppearance())) {
    await apiDelete("/api/me/appearance");
    rememberOwner(null);
  } else {
    await apiPut("/api/me/appearance", settings);
    rememberOwner(account);
  }
  applyAppearance(settings);
}

/** Muda parte da aparência, aplica já e guarda no servidor (com pequena espera). */
export function updateAppearance(patch: Partial<AppearanceSettings>): AppearanceSettings {
  const next = { ...currentAppearance(), ...patch };
  applyAppearance(next);
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    void apiPut("/api/me/appearance", next)
      .then(() => rememberOwner(account))
      .catch(() => undefined);
  }, 500);
  return next;
}

/** Ao entrar: aplica a aparência guardada na conta. Se a conta não tem nenhuma,
 *  a cache que veio de uma conta (de outra pessoa, ou reposta noutro
 *  dispositivo) não fica: volta-se à predefinição. */
export async function syncAppearanceFromServer(accountId: string | null = null): Promise<void> {
  account = accountId;
  try {
    const remote = await apiGet<Partial<AppearanceSettings> & { saved: boolean }>("/api/me/appearance");
    // Com a janela de personalização aberta não se mexe no rascunho.
    if (draft !== null) return;
    if (remote.saved) {
      const { saved: _saved, ...settings } = remote;
      void _saved;
      applyAppearance(normalizeAppearance(settings));
      rememberOwner(accountId);
    } else if (window.localStorage.getItem(OWNER_KEY)) {
      applyAppearance(defaultAppearance());
      rememberOwner(null);
    }
  } catch {
    // Sem servidor: fica a aparência em cache local.
  }
}

/** Aplica a cache local ao arrancar a app (complementa o theme-bootstrap.js). */
export function initAppearance(): void {
  if (typeof window === "undefined") return;
  const settings = currentAppearance();
  const { mode: _mode, palette: _palette, layout: _layout, ...extras } = settings;
  const { mode: _m, palette: _p, layout: _l, ...defaults } = defaultAppearance();
  void [_mode, _palette, _layout, _m, _p, _l];
  if (JSON.stringify(extras) !== JSON.stringify(defaults)) applyAppearance(settings);
}
