import { describe, expect, it } from "vitest";
import { contrast, luminance, parseHex, readableOn } from "./color";
import { deriveElementTokens, ELEMENTS, ElementKey, emptyElementColors, entityTones } from "./elements";
import { baseColors } from "./paletteBase";
import { LAYOUTS, PALETTES } from "./theme";

const COLORS = ["#000000", "#ffffff", "#1e7a4b", "#facc15", "#7dd3fc", "#b91c1c", "#777777", "#a3e635", "#4c0519"];
const contexts = PALETTES.flatMap(({ id: palette }) => (["light", "dark"] as const).map((mode) => ({ palette, mode })));

const derive = (colors: Partial<Record<ElementKey, string>>, context: (typeof contexts)[number], layout = LAYOUTS[0].id) =>
  deriveElementTokens({ ...emptyElementColors(), ...colors }, { ...context, layout, shared: {} });

/** Par texto/fundo final: o que foi calculado ou, sem isso, o da paleta. */
function assertReadable(vars: Record<string, string>, context: (typeof contexts)[number], label: string) {
  const base = baseColors(context.palette, context.mode) as Record<string, string>;
  const value = (name: string) => vars[`--${name}`] ?? base[name];
  const grounds = ["bg", "surface", "surface-2", "surface-3"].map(value);
  for (const name of ["--table-bg", "--hover-bg", "--active-tint-bg"]) if (vars[name]) grounds.push(vars[name]);
  for (const text of ["text", "text-muted", "text-subtle", "brand-text", "link", "danger-text"]) {
    for (const ground of grounds) expect(contrast(value(text), ground), `${label}: --${text} sobre ${ground}`).toBeGreaterThanOrEqual(4.49);
  }
  const pairs = [
    ["--nav-text", "--nav-bg"], ["--nav-text-strong", "--nav-bg"], ["--nav-active-text", "--nav-active-bg"], ["--nav-hover-text", "--nav-hover-bg"],
    ["--topbar-text", "--topbar-bg"], ["--topbar-text-muted", "--topbar-bg"], ["--topbar-text", "--topbar-hover-bg"], ["--topbar-text", "--topbar-control-bg"],
    ["--th-text", "--th-bg"], ["--btn-primary-text", "--btn-primary-bg"], ["--btn-primary-text", "--btn-primary-hover"],
    ["--active-text", "--active-bg"], ["--count-text", "--count-bg"], ["--avatar-text", "--avatar-bg"],
  ];
  for (const [text, background] of pairs) {
    if (vars[text] && vars[background]) expect(contrast(vars[text], vars[background]), `${label}: ${text}`).toBeGreaterThanOrEqual(4.49);
  }
}

describe("cores por elemento", () => {
  it("sem cores escolhidas não muda nada", () => {
    for (const context of contexts) expect(derive({}, context)).toEqual({ vars: {}, adjusted: [] });
  });

  it.each(contexts)("$palette ($mode): qualquer cor em qualquer elemento fica legível", (context) => {
    for (const { key } of ELEMENTS) {
      for (const color of COLORS) assertReadable(derive({ [key]: color }, context).vars, context, `${key} ${color}`);
    }
  });

  it.each(contexts)("$palette ($mode): todas as cores ao mesmo tempo ficam legíveis em cada formatação", (context) => {
    COLORS.forEach((_, shift) => {
      const colors = Object.fromEntries(ELEMENTS.map(({ key }, index) => [key, COLORS[(index * 2 + shift) % COLORS.length]]));
      for (const { id } of LAYOUTS) assertReadable(derive(colors, context, id).vars, context, `mistura ${shift} ${id}`);
    });
  });

  it("cada elemento muda de facto alguma variável", () => {
    for (const { key } of ELEMENTS) expect(Object.keys(derive({ [key]: "#c2410c" }, contexts[0]).vars).length, key).toBeGreaterThan(0);
  });

  it("usa a cor pedida quando já é legível e avisa quando a ajusta", () => {
    const light = contexts[0];
    expect(derive({ page: "#fff7ed" }, light)).toMatchObject({ vars: { "--bg": "#fff7ed" }, adjusted: [] });
    const dark = derive({ page: "#1e1b4b" }, light);
    expect(dark.adjusted).toEqual(["page"]);
    expect(luminance(dark.vars["--bg"])).toBeGreaterThanOrEqual(0.5);
    expect(derive({ text: "#ffff00" }, light).adjusted).toEqual(["text"]);
    expect(derive({ sidebar: "#ffff00", button: "#000000" }, light).adjusted).toEqual([]);
  });

  it("mudar os cartões não muda a barra de topo", () => {
    const { vars } = derive({ card: "#fff7ed" }, contexts[0]);
    expect(vars["--topbar-bg"]).toBe(baseColors("floresta", "light").surface);
  });
});

describe("cores de PMs e instaladores", () => {
  it("o texto é sempre legível, automático ou escolhido", () => {
    for (const background of COLORS) {
      for (const text of [null, ...COLORS]) {
        const tones = entityTones({ background, text, border: null });
        expect(contrast(tones.text, background), `${text} sobre ${background}`).toBeGreaterThanOrEqual(4.49);
        expect(tones.background).toBe(background);
      }
    }
  });

  it("respeita as três cores escolhidas quando se leem bem", () => {
    const color = { background: "#facc15", text: "#1f2937", border: "#a16207" };
    expect(entityTones(color)).toEqual({ ...color, adjusted: false });
    expect(entityTones({ ...color, text: "#ffffff" }).adjusted).toBe(true);
  });
});

describe("código HEX", () => {
  it("aceita as formas habituais e recusa o resto", () => {
    expect(parseHex("#1E7A4B")).toBe("#1e7a4b");
    expect(parseHex(" 1e7a4b ")).toBe("#1e7a4b");
    expect(parseHex("#abc")).toBe("#aabbcc");
    for (const bad of ["", "#12", "#12345", "verde", "#1e7a4g", "#1e7a4b00"]) expect(parseHex(bad), bad).toBeNull();
  });

  it("o texto automático cumpre AA em qualquer cinzento", () => {
    for (let value = 0; value < 256; value += 1) {
      const gray = `#${value.toString(16).padStart(2, "0").repeat(3)}`;
      expect(contrast(readableOn(gray), gray), gray).toBeGreaterThanOrEqual(4.5);
    }
  });
});
