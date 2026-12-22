import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BASE_TOKENS, baseColors } from "./paletteBase";
import { PALETTES } from "./theme";

const app = readFileSync("src/styles/app.css", "utf8");
const palettes = readFileSync("src/styles/palettes.css", "utf8");
const layouts = readFileSync("src/styles/layouts.css", "utf8");
const fonts = readFileSync("src/styles/fonts.ts", "utf8");

const declarations = (block: string | undefined): Record<string, string> =>
  Object.fromEntries([...(block ?? "").matchAll(/--([\w-]+):\s*([^;]+);/g)].map((match) => [match[1], match[2].trim().toLowerCase()]));

describe("cópia das cores das paletas", () => {
  it.each(PALETTES.flatMap(({ id }) => (["light", "dark"] as const).map((mode) => ({ id, mode }))))(
    "$id ($mode) coincide com o CSS",
    ({ id, mode }) => {
      const selector = mode === "light" ? ':not\\(\\[data-theme="dark"\\]\\)' : '\\[data-theme="dark"\\]';
      const css: Record<string, string> = {
        ...declarations(app.match(/:root\s*\{([^}]*)\}/)?.[1]),
        ...(mode === "dark" ? declarations(app.match(/:root\[data-theme="dark"\]\s*\{([^}]*)\}/)?.[1]) : {}),
        ...declarations(palettes.match(new RegExp(`:root\\[data-palette="${id}"\\]${selector}\\s*\\{([^}]*)\\}`))?.[1]),
      };
      const copy = baseColors(id, mode);
      for (const name of BASE_TOKENS) expect(copy[name], `--${name}`).toBe(css[name]);
    },
  );
});

describe("tipos de letra", () => {
  it("cada letra escolhida tem regra de texto, de títulos e ficheiros próprios", async () => {
    const { FONTS } = await import("./appearance");
    for (const font of FONTS) {
      if (font.id !== "sistema") {
        expect(layouts, font.id).toContain(`:root[data-font="${font.id}"]`);
        const folder = font.id === "ibm_plex" ? "ibm-plex-sans" : font.id === "source_sans" ? "source-sans-3" : font.id === "source_serif" ? "source-serif-4" : font.id.replace(/_/g, "-");
        expect(fonts, font.id).toContain(`@fontsource/${folder}/`);
      }
      expect(layouts, font.id).toContain(`:root[data-heading-font="${font.id}"]`);
    }
  });
});
