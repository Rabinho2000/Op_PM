// Contas de cor partilhadas: conversão, mistura e contraste WCAG.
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
export function adjustUntil(color: string, backgrounds: string[], ratio: number, toward: string): string {
  let current = color;
  for (let step = 0; step <= 25; step += 1) {
    if (backgrounds.every((bg) => contrast(current, bg) >= ratio)) return current;
    current = mix(color, toward, Math.min(1, (step + 1) * 0.04));
  }
  return current;
}

export const WHITE = "#ffffff";
export const INK = "#111614";
export const rgba = (hex: string, alpha: number) => {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
};

/** Texto escuro ou claro, o que se ler melhor sobre `background` (sempre >= 4,5:1). */
export function readableOn(background: string): string {
  const best = contrast(WHITE, background) >= contrast(INK, background) ? WHITE : INK;
  // Nos tons médios nem o branco nem o tinta chegam lá: o preto puro chega.
  return contrast(best, background) >= 4.5 ? best : "#000000";
}

/** Tom vizinho de `background` para hover/ativo, sem tirar leitura ao texto `strong`. */
export function shade(background: string, strong: string, amount: number): string {
  const towards = mix(background, strong, amount);
  if (contrast(strong, towards) >= 4.5) return towards;
  return mix(background, strong === WHITE ? "#000000" : WHITE, amount);
}

/** Aceita «#1e7a4b», «1E7A4B» ou «#abc» e devolve #rrggbb; null se não for uma cor. */
export function parseHex(value: string): string | null {
  const digits = value.trim().replace(/^#/, "").toLowerCase();
  if (/^[0-9a-f]{6}$/.test(digits)) return `#${digits}`;
  if (/^[0-9a-f]{3}$/.test(digits)) return `#${[...digits].map((c) => c + c).join("")}`;
  return null;
}
