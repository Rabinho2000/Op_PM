import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PALETTES } from "../theme/theme";

// Os temas opcionais só substituem alguns tokens; mede-se o contraste do
// resultado efetivo (tokens base de app.css + substituições do tema).
const app = readFileSync("src/styles/app.css", "utf8");
const palettes = readFileSync("src/styles/palettes.css", "utf8");

function declarations(block: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const match of block.matchAll(/--([\w-]+):\s*([^;]+);/g)) result[match[1]] = match[2].trim();
  return result;
}

const base = {
  light: declarations(app.match(/:root\s*\{([^}]*)\}/)?.[1] ?? ""),
  dark: declarations(app.match(/:root\[data-theme="dark"\]\s*\{([^}]*)\}/)?.[1] ?? ""),
};

function paletteBlock(id: string, mode: "light" | "dark"): Record<string, string> {
  const selector =
    mode === "light"
      ? `:root\\[data-palette="${id}"\\]:not\\(\\[data-theme="dark"\\]\\)`
      : `:root\\[data-palette="${id}"\\]\\[data-theme="dark"\\]`;
  const block = palettes.match(new RegExp(`${selector}\\s*\\{([^}]*)\\}`))?.[1];
  if (!block) throw new Error(`Tema ${id} (${mode}) sem bloco em palettes.css.`);
  return declarations(block);
}

function luminance(hex: string): number {
  const channels = hex.match(/[\da-fA-F]{2}/g)!.map((c) => {
    const v = parseInt(c, 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function ratio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const TEXT_PAIRS = [
  ["text", "bg"],
  ["text", "surface"],
  ["text", "surface-2"],
  ["text-muted", "bg"],
  ["text-muted", "surface"],
  ["text-subtle", "bg"],
  ["text-subtle", "surface"],
  ["sidebar-text", "sidebar-bg"],
  ["table-head-text", "table-head-bg"],
  ["brand", "brand-soft"],
  ["neutral", "neutral-soft"],
] as const;

const cases = PALETTES.filter((palette) => palette.id !== "floresta").flatMap((palette) =>
  (["light", "dark"] as const).map((mode) => ({ id: palette.id, mode })),
);

describe("contraste dos temas de cor opcionais", () => {
  it.each(cases)("tema $id ($mode) cumpre WCAG AA", ({ id, mode }) => {
    const tokens = { ...base[mode], ...paletteBlock(id, mode) };
    for (const [foreground, background] of TEXT_PAIRS) {
      expect(ratio(tokens[foreground], tokens[background]), `${id} ${mode}: --${foreground} sobre --${background}`).toBeGreaterThanOrEqual(4.5);
    }
    for (const background of ["bg", "surface"]) {
      expect(ratio(tokens["focus-color"], tokens[background]), `${id} ${mode}: foco sobre --${background}`).toBeGreaterThanOrEqual(3);
    }
  });
});
