// Do que a pessoa escolheu (cor por elemento) para as variáveis CSS que cada
// elemento usa (styles/elements.css). Regras:
//  - o texto tem sempre contraste WCAG AA (4,5:1) com todos os fundos onde aparece;
//  - fundo da página, cartões, linhas de tabela e hover levam texto normal por
//    cima, por isso têm de ser claros no modo claro e escuros no modo escuro;
//  - menu, barra de topo, cabeçalhos, botões e ativos aceitam qualquer cor: o
//    texto deles é calculado a partir do fundo.
// Quando uma cor tem de ser ajustada, a chave vai em `adjusted` para a janela avisar.
import { adjustUntil, contrast, INK, luminance, mix, readableOn, rgba, shade, WHITE } from "./color";
import { BaseToken, baseColors } from "./paletteBase";
import type { LayoutId, PaletteId } from "./theme";

export const ELEMENTS = [
  { key: "secondary", label: "Cor secundária", hint: "Botões secundários, contadores e avatares sem cor própria." },
  { key: "page", label: "Fundo geral", hint: "O fundo por trás de todas as páginas." },
  { key: "sidebar", label: "Barra lateral", hint: "Menu lateral, incluindo o do telemóvel." },
  { key: "topbar", label: "Barra de navegação superior", hint: "Título da página, avisos e conta." },
  { key: "card", label: "Cartões", hint: "Cartões, painéis, janelas e campos." },
  { key: "table_head", label: "Cabeçalhos das tabelas", hint: "A primeira linha de cada tabela." },
  { key: "table", label: "Linhas das tabelas", hint: "O fundo das linhas." },
  { key: "button", label: "Botões principais", hint: "Guardar, criar e outras ações principais." },
  { key: "text", label: "Texto principal", hint: "Títulos e texto corrido." },
  { key: "text_muted", label: "Texto secundário", hint: "Legendas, notas e etiquetas." },
  { key: "border", label: "Contornos e separadores", hint: "Linhas entre elementos e à volta dos campos." },
  { key: "active", label: "Elementos ativos e selecionados", hint: "Página atual, separador aberto e opção escolhida." },
  { key: "hover", label: "Ao passar o rato", hint: "Linhas, botões e opções sob o rato." },
] as const;

export type ElementKey = (typeof ELEMENTS)[number]["key"];
export type ElementColors = Record<ElementKey, string | null>;
export type EffectiveMode = "light" | "dark";
export type ModeColors = Record<EffectiveMode, ElementColors>;

export function emptyElementColors(): ElementColors {
  return Object.fromEntries(ELEMENTS.map(({ key }) => [key, null])) as ElementColors;
}

export function emptyModeColors(): ModeColors {
  return { light: emptyElementColors(), dark: emptyElementColors() };
}

type Vars = Record<string, string>;

// Limites de luminância dos fundos com texto normal por cima.
const LIGHT_MIN = 0.5;
const DARK_MAX = 0.1;

/** Aproxima um fundo do branco (modo claro) ou do preto (escuro) só o necessário. */
export function fitSurface(color: string, mode: EffectiveMode): string {
  const fits = (value: string) => (mode === "light" ? luminance(value) >= LIGHT_MIN : luminance(value) <= DARK_MAX);
  for (let step = 0; step <= 25; step += 1) {
    const candidate = mix(color, mode === "light" ? WHITE : "#000000", step * 0.04);
    if (fits(candidate)) return candidate;
  }
  return mode === "light" ? WHITE : "#000000";
}

/** Fundo, textos e realces de uma barra (menu ou topo) a partir da cor dela. */
export function barTones(background: string, accentBase: string) {
  const strong = readableOn(background);
  const soft = adjustUntil(mix(strong, background, 0.25), [background], 4.5, strong);
  return {
    strong,
    soft,
    accent: adjustUntil(accentBase, [background], 3, strong),
    hover: shade(background, strong, 0.08),
    active: shade(background, strong, 0.14),
    dividerSoft: rgba(strong, 0.12),
    dividerStrong: rgba(strong, 0.2),
  };
}

// Textos que a paleta garante sobre os seus fundos; com outros fundos voltam a ser verificados.
const TEXT_TOKENS: BaseToken[] = [
  "brand", "brand-strong", "brand-text", "link", "link-hover", "focus-color",
  "accent", "success", "warning", "warning-text", "danger", "danger-text", "danger-icon",
  "info", "info-text", "violet", "neutral",
];

export function deriveElementTokens(
  colors: ElementColors,
  context: { palette: PaletteId; layout: LayoutId; mode: EffectiveMode; shared: Vars },
): { vars: Vars; adjusted: ElementKey[] } {
  const vars: Vars = {};
  if (!Object.values(colors).some(Boolean)) return { vars, adjusted: [] };

  const { mode, layout, shared } = context;
  const base = baseColors(context.palette, mode);
  const toward = mode === "light" ? "#000000" : WHITE;
  const adjusted = new Set<ElementKey>();
  const current = (token: BaseToken) => vars[`--${token}`] ?? shared[`--${token}`] ?? base[token];
  const surface = (key: ElementKey): string | null => {
    const chosen = colors[key];
    if (!chosen) return null;
    const fitted = fitSurface(chosen, mode);
    if (fitted !== chosen.toLowerCase()) adjusted.add(key);
    return fitted;
  };

  // --- Fundos com texto normal ---
  const page = surface("page");
  const card = surface("card");
  const table = surface("table");
  const hover = surface("hover");
  if (page) vars["--bg"] = page;
  if (card) {
    const second = mix(card, toward, 0.05);
    Object.assign(vars, {
      "--surface": card,
      "--surface-2": second,
      "--surface-3": mix(card, toward, 0.1),
      "--neutral-soft": second,
      "--skeleton-highlight": second,
    });
    // A barra de topo e o menu claro da «Compacta» usam a cor dos cartões por
    // omissão: ficam como estavam, porque se escolhem à parte.
    if (!colors.topbar) {
      Object.assign(vars, {
        "--topbar-bg": base.surface,
        "--topbar-control-bg": base.surface,
        "--topbar-hover-bg": base["surface-2"],
      });
    }
    if (!colors.sidebar && layout === "compacta") vars["--nav-bg"] = base["surface-2"];
  }
  if (table) vars["--table-bg"] = table;
  const cardColor = current("surface");
  const grounds = [current("bg"), cardColor, current("surface-2"), current("surface-3")];
  if (card) grounds.push(base.surface, base["surface-2"]);
  if (table) grounds.push(table);

  if (hover) {
    Object.assign(vars, {
      "--hover-bg": hover,
      "--hover-strong-bg": hover,
      "--hover-accent-bg": hover,
    });
    if (!colors.topbar) vars["--topbar-hover-bg"] = hover;
    grounds.push(hover);
  }

  if (colors.active) {
    const active = colors.active;
    const tint = mix(active, cardColor, 0.86);
    grounds.push(tint);
    Object.assign(vars, {
      "--active-bg": active,
      "--active-text": readableOn(active),
      "--active-solid-bg": active,
      "--active-solid-text": readableOn(active),
      "--active-tint-bg": tint,
      "--active-soft-bg": tint,
      "--nav-active-bg": active,
      "--nav-active-text": readableOn(active),
    });
  }

  // --- Textos ---
  const readable = (color: string) => adjustUntil(color, grounds, 4.5, toward);
  const text = readable(colors.text ?? base.text);
  if (colors.text && text !== colors.text.toLowerCase()) adjusted.add("text");
  if (text !== base.text) vars["--text"] = text;
  const muted = readable(colors.text_muted ?? base["text-muted"]);
  if (colors.text_muted && muted !== colors.text_muted.toLowerCase()) adjusted.add("text_muted");
  if (muted !== base["text-muted"]) vars["--text-muted"] = muted;
  const subtle = colors.text_muted ? muted : readable(base["text-subtle"]);
  if (subtle !== base["text-subtle"]) vars["--text-subtle"] = subtle;
  for (const token of TEXT_TOKENS) {
    const before = current(token);
    const after = readable(before);
    if (after !== before) vars[`--${token}`] = after;
  }

  if (colors.active) {
    const onSurface = readable(colors.active);
    Object.assign(vars, {
      "--active-on-surface": onSurface,
      "--active-accent": onSurface,
      "--tab-active-text": onSurface,
    });
  }

  // --- Contornos ---
  if (colors.border) {
    vars["--border"] = colors.border;
    // Os campos precisam de um contorno visível (WCAG 1.4.11: 3:1).
    vars["--border-strong"] = adjustUntil(colors.border, [current("bg"), cardColor], 3, toward);
    if (!colors.topbar) vars["--topbar-border"] = colors.border;
  } else if (page || card) {
    const strong = adjustUntil(base["border-strong"], [current("bg"), cardColor], 3, toward);
    if (strong !== base["border-strong"]) vars["--border-strong"] = strong;
  }

  // --- Botões ---
  if (colors.button) {
    const onButton = readableOn(colors.button);
    Object.assign(vars, {
      "--btn-primary-bg": colors.button,
      "--btn-primary-text": onButton,
      "--btn-primary-hover": mix(colors.button, onButton === WHITE ? "#000000" : WHITE, 0.18),
    });
  }
  if (colors.secondary) {
    const secondary = readable(colors.secondary);
    if (secondary !== colors.secondary.toLowerCase()) adjusted.add("secondary");
    const soft = mix(secondary, cardColor, 0.86);
    const onSoft = adjustUntil(secondary, [soft], 4.5, toward);
    Object.assign(vars, {
      "--btn-text": secondary,
      "--btn-border": secondary,
      "--btn-border-hover": secondary,
      "--count-bg": soft,
      "--count-text": onSoft,
      "--avatar-bg": soft,
      "--avatar-text": onSoft,
    });
  }

  // --- Tabelas ---
  if (colors.table_head) {
    const onHead = readableOn(colors.table_head);
    Object.assign(vars, {
      "--th-bg": colors.table_head,
      "--th-text": onHead,
      "--list-head-bg": colors.table_head,
      "--list-head-text": onHead,
    });
  }

  // --- Menu e barra de topo ---
  const accentBase = colors.active ?? shared["--sidebar-accent"] ?? (mode === "light" ? "#8fdcb0" : "#5fd393");
  if (colors.sidebar) {
    const tones = barTones(colors.sidebar, accentBase);
    Object.assign(vars, {
      "--nav-bg": colors.sidebar,
      "--nav-text": tones.soft,
      "--nav-text-strong": tones.strong,
      "--nav-label": tones.soft,
      "--nav-hover-bg": tones.hover,
      "--nav-hover-text": tones.strong,
      "--nav-accent": tones.accent,
      "--nav-divider": tones.dividerSoft,
      "--nav-divider-strong": tones.dividerStrong,
      "--nav-focus": `0 0 0 3px ${tones.accent}`,
      "--nav-brand-bg": colors.sidebar,
      "--nav-brand-text": tones.strong,
      "--nav-brand-sub": tones.soft,
    });
    if (!colors.active) Object.assign(vars, { "--nav-active-bg": tones.active, "--nav-active-text": tones.strong });
  }
  if (hover) {
    const navBackground =
      colors.sidebar ?? (layout === "compacta" ? base["surface-2"] : shared["--sidebar-bg"] ?? base["sidebar-bg"]);
    const navHover = mix(navBackground, hover, 0.25);
    Object.assign(vars, { "--nav-hover-bg": navHover, "--nav-hover-text": readableOn(navHover) });
  }
  if (colors.topbar) {
    const tones = barTones(colors.topbar, accentBase);
    Object.assign(vars, {
      "--topbar-bg": colors.topbar,
      "--topbar-text": tones.strong,
      "--topbar-text-muted": tones.soft,
      "--topbar-border": mix(colors.topbar, tones.strong, 0.2),
      "--topbar-hover-bg": tones.active,
      "--topbar-control-bg": tones.hover,
      "--topbar-control-border": mix(colors.topbar, tones.strong, 0.35),
      // Na formatação «Navegação no topo», a barra das áreas é a mesma peça.
      "--topnav-bg": colors.topbar,
      "--topnav-text": tones.soft,
      "--topnav-text-strong": tones.strong,
      "--topnav-accent": tones.accent,
      "--topnav-focus": `0 0 0 3px ${tones.accent}`,
    });
    // O texto secundário também aparece sobre os botões da barra.
    vars["--topbar-text-muted"] = adjustUntil(tones.soft, [colors.topbar, tones.hover, tones.active], 4.5, tones.strong);
  }

  return { vars, adjusted: ELEMENTS.map(({ key }) => key).filter((key) => adjusted.has(key)) };
}

// --- Cores de PMs e instaladores ---------------------------------------------

export interface EntityPalette {
  background: string;
  text: string | null;
  border: string | null;
}

/** Cores finais de um PM ou instalador: texto sempre legível sobre o fundo. */
export function entityTones(color: EntityPalette): { background: string; text: string; border: string; adjusted: boolean } {
  const { background } = color;
  const extreme = readableOn(background);
  const text = color.text ? adjustUntil(color.text, [background], 4.5, extreme) : extreme;
  return {
    background,
    text,
    border: color.border ?? mix(background, luminance(background) > 0.5 ? INK : WHITE, 0.25),
    adjusted: color.text !== null && contrast(color.text, background) < 4.5,
  };
}
