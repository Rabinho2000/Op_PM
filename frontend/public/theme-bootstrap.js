// Aplica o tema (claro/escuro), a paleta de cores e a formatação escolhidas antes do primeiro paint, sem flash.
// É um ficheiro externo e não um <script> inline para a CSP (script-src 'self')
// não precisar de 'unsafe-inline'. Carregado de forma síncrona no <head>.
(() => {
  try {
    const root = document.documentElement;
    let preference = "system";
    try {
      const saved = window.localStorage.getItem("op_pm_theme_v1");
      if (saved === "light" || saved === "dark" || saved === "system") preference = saved;
    } catch {}
    let systemDark = false;
    try {
      systemDark = typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches;
    } catch {}
    const theme = preference === "system" ? (systemDark ? "dark" : "light") : preference;
    root.dataset.theme = theme;
    try {
      const palette = window.localStorage.getItem("op_pm_palette_v1");
      if (palette === "areia" || palette === "ardosia" || palette === "verde" || palette === "contraste") root.dataset.palette = palette;
    } catch {}
    try {
      const layout = window.localStorage.getItem("op_pm_layout_v1");
      if (layout === "compacta" || layout === "topo") root.dataset.layout = layout;
    } catch {}
    try {
      // Personalização avançada: letra, tamanho do texto e cores (tons já calculados).
      const extras = JSON.parse(window.localStorage.getItem("op_pm_appearance_v1") || "{}");
      const isFont = (value) => typeof value === "string" && /^[a-z_]{1,30}$/.test(value);
      if (isFont(extras.font) && extras.font !== "sistema") root.dataset.font = extras.font;
      if (isFont(extras.heading_font) && extras.heading_font !== "igual") root.dataset.headingFont = extras.heading_font;
      if (extras.text_size === "grande") root.dataset.textSize = "grande";
      const vars = JSON.parse(window.localStorage.getItem("op_pm_appearance_vars_v1") || "null");
      const forTheme = vars && vars[theme];
      if (forTheme) {
        for (const name of Object.keys(forTheme)) {
          if (/^--[a-z0-9-]+$/.test(name) && typeof forTheme[name] === "string") root.style.setProperty(name, forTheme[name]);
        }
      }
    } catch {}
    root.style.colorScheme = theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", theme === "dark" ? "#101d1a" : "#1e7a4b");
  } catch {}
})();
