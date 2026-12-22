export type ThemePreference = "light" | "dark" | "system";
export type EffectiveTheme = "light" | "dark";

export interface ThemeState {
  preference: ThemePreference;
  effective: EffectiveTheme;
}

export const THEME_STORAGE_KEY = "op_pm_theme_v1";
const SYSTEM_THEME_QUERY = "(prefers-color-scheme: dark)";
const THEME_COLORS: Record<EffectiveTheme, string> = {
  light: "#1e7a4b",
  dark: "#101d1a",
};

type ThemeSubscriber = (state: ThemeState) => void;

let state: ThemeState | null = null;
const subscribers = new Set<ThemeSubscriber>();
let storageListening = false;
let mediaQuery: MediaQueryList | null = null;

function isThemePreference(value: string | null): value is ThemePreference {
  return value === "light" || value === "dark" || value === "system";
}

export function readPreference(): ThemePreference {
  try {
    const value = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isThemePreference(value) ? value : "system";
  } catch {
    return "system";
  }
}

export function resolveTheme(preference: ThemePreference, systemDark: boolean): EffectiveTheme {
  if (preference === "system") return systemDark ? "dark" : "light";
  return preference;
}

export function applyTheme(effective: EffectiveTheme): void {
  if (typeof document === "undefined") return;

  const root = document.documentElement;
  root.dataset.theme = effective;
  root.style.colorScheme = effective;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", THEME_COLORS[effective]);
}

function readSystemDark(): boolean {
  try {
    return typeof window.matchMedia === "function" && window.matchMedia(SYSTEM_THEME_QUERY).matches;
  } catch {
    return false;
  }
}

function notifySubscribers(): void {
  if (!state) return;
  for (const subscriber of subscribers) subscriber(state);
}

function stopMediaListener(): void {
  if (!mediaQuery) return;
  try {
    if (typeof mediaQuery.removeEventListener === "function") {
      mediaQuery.removeEventListener("change", handleSystemChange);
    } else {
      mediaQuery.removeListener(handleSystemChange);
    }
  } catch {
    // Um browser sem suporte completo a MediaQueryList não bloqueia o tema atual.
  }
  mediaQuery = null;
}

function synchronizeListeners(): void {
  if (typeof window === "undefined") return;

  if (subscribers.size === 0) {
    if (storageListening) {
      window.removeEventListener("storage", handleStorageChange);
      storageListening = false;
    }
    stopMediaListener();
    return;
  }

  if (!storageListening) {
    window.addEventListener("storage", handleStorageChange);
    storageListening = true;
  }

  if (state?.preference !== "system") {
    stopMediaListener();
    return;
  }
  if (mediaQuery) return;

  try {
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia(SYSTEM_THEME_QUERY);
    if (typeof query.addEventListener === "function") {
      query.addEventListener("change", handleSystemChange);
    } else {
      query.addListener(handleSystemChange);
    }
    mediaQuery = query;
  } catch {
    mediaQuery = null;
  }
}

function updateState(preference: ThemePreference, systemDark = readSystemDark()): void {
  state = { preference, effective: resolveTheme(preference, systemDark) };
  applyTheme(state.effective);
  synchronizeListeners();
  notifySubscribers();
}

function handleSystemChange(event: MediaQueryListEvent): void {
  if (state?.preference === "system") updateState("system", event.matches);
}

function handleStorageChange(event: StorageEvent): void {
  if (event.key !== null && event.key !== THEME_STORAGE_KEY) return;
  updateState(isThemePreference(event.newValue) ? event.newValue : "system");
}

export function getThemeState(): ThemeState {
  if (!state) {
    const preference = readPreference();
    state = { preference, effective: resolveTheme(preference, readSystemDark()) };
    applyTheme(state.effective);
  }
  return state;
}

export function setPreference(preference: ThemePreference): void {
  const safePreference = isThemePreference(preference) ? preference : "system";
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, safePreference);
  } catch {
    // A preferência continua aplicada nesta sessão mesmo sem armazenamento.
  }
  updateState(safePreference);
}

/** Aplica um modo sem o guardar (janela de personalização). */
export function previewPreference(preference: ThemePreference): void {
  updateState(preference);
}

export function subscribeTheme(subscriber: ThemeSubscriber): () => void {
  getThemeState();
  subscribers.add(subscriber);
  synchronizeListeners();
  return () => {
    subscribers.delete(subscriber);
    synchronizeListeners();
  };
}

// --- Temas de cor (paletas) -----------------------------------------------
// Cada pessoa escolhe a paleta no painel inicial; fica guardada neste browser
// e aplica-se como `data-palette` no <html> (tokens em styles/palettes.css).
// «Floresta» é o tema por omissão (tokens de app.css, sem atributo).

export type PaletteId = "floresta" | "areia" | "ardosia" | "verde" | "contraste";

export interface PaletteOption {
  id: PaletteId;
  label: string;
  description: string;
  // Amostras para a pré-visualização: fundo, barra lateral, cabeçalho de tabela, ação.
  light: [string, string, string, string];
  dark: [string, string, string, string];
}

export const PALETTES: PaletteOption[] = [
  { id: "floresta", label: "Floresta", description: "Verde-escuro Solcor na barra lateral e nas tabelas.", light: ["#e4e9e5", "#0f3a25", "#174d32", "#1e7a4b"], dark: ["#080a09", "#000000", "#1c201e", "#5fd393"] },
  { id: "areia", label: "Areia e carvão", description: "Tons quentes de papel, barra lateral carvão.", light: ["#f1ede4", "#24302a", "#e6dfcf", "#1e7a4b"], dark: ["#110f0d", "#0a0908", "#26231f", "#5fd393"] },
  { id: "ardosia", label: "Ardósia azul", description: "Estrutura azul-ardósia, verde só nas ações.", light: ["#e6eaf0", "#1c2a38", "#2b3d4f", "#1e7a4b"], dark: ["#080d12", "#05080c", "#1a2530", "#5fd393"] },
  { id: "verde", label: "Verde Solcor forte", description: "Barra lateral e tabelas no verde da marca.", light: ["#ecf5ef", "#1a6e43", "#1a6e43", "#1e7a4b"], dark: ["#03100a", "#010805", "#0f2c1d", "#3ee08a"] },
  { id: "contraste", label: "Preto e branco", description: "Neutro de alto contraste, verde só nas ações.", light: ["#ebebeb", "#161616", "#161616", "#1e7a4b"], dark: ["#000000", "#000000", "#1c1c1c", "#5fd393"] },
];

export const PALETTE_STORAGE_KEY = "op_pm_palette_v1";
export const DEFAULT_PALETTE: PaletteId = "floresta";

function isPaletteId(value: string | null): value is PaletteId {
  return PALETTES.some((palette) => palette.id === value);
}

export function readPalette(): PaletteId {
  try {
    const value = window.localStorage.getItem(PALETTE_STORAGE_KEY);
    return isPaletteId(value) ? value : DEFAULT_PALETTE;
  } catch {
    return DEFAULT_PALETTE;
  }
}

export function applyPalette(palette: PaletteId): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (palette === DEFAULT_PALETTE) delete root.dataset.palette;
  else root.dataset.palette = palette;
}

export function setPalette(palette: PaletteId): void {
  try {
    window.localStorage.setItem(PALETTE_STORAGE_KEY, palette);
  } catch {
    // Sem armazenamento local: o tema dura só esta visita.
  }
  applyPalette(palette);
}

// --- Formatação (estrutura da interface) -------------------------------------
// Independente das cores: muda o menu, a barra de topo, botões, abas e letra.
// Aplica-se como `data-layout` no <html> (estilos em styles/layouts.css);
// «atual» é a formatação de sempre, sem atributo.

export type LayoutId = "atual" | "compacta" | "topo";

export interface LayoutOption {
  id: LayoutId;
  label: string;
  description: string;
}

export const LAYOUTS: LayoutOption[] = [
  { id: "atual", label: "Atual", description: "Menu lateral escuro e cartões amplos." },
  { id: "compacta", label: "Compacta", description: "Menu claro com secções, pesquisa no topo e mais informação no ecrã." },
  { id: "topo", label: "Navegação no topo", description: "Sem menu lateral: as áreas ficam numa barra no topo." },
];

export const LAYOUT_STORAGE_KEY = "op_pm_layout_v1";
export const DEFAULT_LAYOUT: LayoutId = "atual";
export const LAYOUT_CHANGE_EVENT = "op-pm-layout-change";

function isLayoutId(value: string | null): value is LayoutId {
  return LAYOUTS.some((layout) => layout.id === value);
}

/** A formatação no ecrã: a que está em pré-visualização ou, sem ela, a guardada. */
export function activeLayout(): LayoutId {
  return layoutPreview ?? readLayout();
}

let layoutPreview: LayoutId | null = null;

/** Mostra uma formatação sem a guardar; `null` termina a pré-visualização. */
export function previewLayout(layout: LayoutId | null): void {
  const before = activeLayout();
  layoutPreview = layout;
  const after = activeLayout();
  applyLayout(after);
  if (after !== before) window.dispatchEvent(new Event(LAYOUT_CHANGE_EVENT));
}

export function readLayout(): LayoutId {
  try {
    const value = window.localStorage.getItem(LAYOUT_STORAGE_KEY);
    return isLayoutId(value) ? value : DEFAULT_LAYOUT;
  } catch {
    return DEFAULT_LAYOUT;
  }
}

export function applyLayout(layout: LayoutId): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (layout === DEFAULT_LAYOUT) delete root.dataset.layout;
  else root.dataset.layout = layout;
}

export function setLayout(layout: LayoutId): void {
  try {
    window.localStorage.setItem(LAYOUT_STORAGE_KEY, layout);
  } catch {
    // Sem armazenamento local: a formatação dura só esta visita.
  }
  applyLayout(layout);
  window.dispatchEvent(new Event(LAYOUT_CHANGE_EVENT));
}
