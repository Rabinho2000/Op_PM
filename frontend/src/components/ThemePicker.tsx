import { useState } from "react";
import { createPortal } from "react-dom";
import { Popover, onOptionKeyDown } from "../pages/ProjectsClickupControls";
import { useTheme } from "../theme/ThemeContext";
import { LAYOUTS, LayoutId, PALETTES, PaletteId, readLayout, readPalette, ThemePreference } from "../theme/theme";
import { updateAppearance } from "../theme/appearance";
import { useSession } from "../session/SessionContext";
import AppearanceCustomizer from "./AppearanceCustomizer";
import { EntityColorsManager } from "./EntityColors";
import Icon from "./Icon";
import "./ThemePicker.css";

// Botão «Aparência» da barra de topo: cada pessoa escolhe o modo (claro, escuro
// ou do sistema), a formatação e a paleta de cores. Fica guardado na conta.

const MODES: { value: ThemePreference; label: string }[] = [
  { value: "light", label: "Claro" },
  { value: "dark", label: "Escuro" },
  { value: "system", label: "Sistema" },
];

export default function ThemePicker({ className = "" }: { className?: string }) {
  const { preference, effective } = useTheme();
  const { can } = useSession();
  const [customizing, setCustomizing] = useState(false);
  const [coloring, setColoring] = useState(false);
  const [palette, setPaletteState] = useState<PaletteId>(readPalette);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [layout, setLayoutState] = useState<LayoutId>(readLayout);

  function chooseLayout(id: LayoutId) {
    updateAppearance({ layout: id });
    setLayoutState(id);
  }

  function choose(id: PaletteId) {
    updateAppearance({ palette: id });
    setPaletteState(id);
  }

  return (
    <>
      <button
        type="button"
        className={`btn theme-picker__trigger ${className}`}
        aria-label="Aparência"
        title="Aparência: modo, formatação e cores"
        aria-haspopup="dialog"
        aria-expanded={anchor !== null}
        onClick={(event) => {
          // A janela avançada pode ter mudado a paleta ou a formatação: lê o estado atual.
          setPaletteState(readPalette());
          setLayoutState(readLayout());
          setAnchor(anchor ? null : event.currentTarget);
        }}
      >
        <Icon name="sun" size={16} />
        <span className="theme-picker__trigger-label">Aparência</span>
      </button>
      {anchor && (
        <Popover anchor={anchor} label="Aparência" onClose={() => setAnchor(null)}>
          <div className="theme-picker">
            <button
              type="button"
              className="btn btn--sm theme-picker__advanced"
              onClick={() => {
                setAnchor(null);
                setCustomizing(true);
              }}
            >
              <Icon name="palette" size={14} /> Personalização avançada…
            </button>
            {can("entity_color.manage") && (
              <button
                type="button"
                className="btn btn--sm btn--ghost theme-picker__advanced"
                onClick={() => {
                  setAnchor(null);
                  setColoring(true);
                }}
              >
                <Icon name="users" size={14} /> Cores de PMs e instaladores…
              </button>
            )}
            <div className="cu-popover__title">Modo</div>
            <div className="segmented theme-picker__modes" role="group" aria-label="Modo">
              {MODES.map((mode) => (
                <button key={mode.value} type="button" aria-pressed={preference === mode.value} onClick={() => updateAppearance({ mode: mode.value })}>
                  {mode.label}
                </button>
              ))}
            </div>
            <div className="cu-popover__title">Formatação</div>
            <div role="radiogroup" aria-label="Formatação" onKeyDown={onOptionKeyDown}>
              {LAYOUTS.map((option) => {
                const current = option.id === layout;
                return (
                  <button
                    key={option.id}
                    type="button"
                    role="radio"
                    aria-checked={current}
                    className="cu-option theme-picker__option"
                    onClick={() => chooseLayout(option.id)}
                  >
                    <span className={`theme-picker__layout theme-picker__layout--${option.id}`} aria-hidden="true">
                      <span />
                      <span />
                    </span>
                    <span className="theme-picker__text">
                      <span className="cu-option__label">{option.label}</span>
                      <span className="theme-picker__desc">{option.description}</span>
                    </span>
                    {current && <span className="cu-check" aria-hidden="true">✓</span>}
                  </button>
                );
              })}
            </div>
            <div className="cu-popover__title">Cores</div>
            <div role="radiogroup" aria-label="Cores" onKeyDown={onOptionKeyDown}>
              {PALETTES.map((option) => {
                const swatches = effective === "dark" ? option.dark : option.light;
                const current = option.id === palette;
                return (
                  <button
                    key={option.id}
                    type="button"
                    role="radio"
                    aria-checked={current}
                    className="cu-option theme-picker__option"
                    onClick={() => choose(option.id)}
                  >
                    <span className="theme-picker__swatches" aria-hidden="true">
                      {swatches.map((color, index) => (
                        <span key={index} style={{ background: color }} />
                      ))}
                    </span>
                    <span className="theme-picker__text">
                      <span className="cu-option__label">{option.label}</span>
                      <span className="theme-picker__desc">{option.description}</span>
                    </span>
                    {current && <span className="cu-check" aria-hidden="true">✓</span>}
                  </button>
                );
              })}
            </div>
          </div>
        </Popover>
      )}
      {/* Fora da barra de topo (que cria a sua própria camada), para a janela ficar por cima de tudo. */}
      {customizing && createPortal(<AppearanceCustomizer onClose={() => setCustomizing(false)} />, document.body)}
      {coloring && createPortal(<EntityColorsManager onClose={() => setColoring(false)} />, document.body)}
    </>
  );
}
