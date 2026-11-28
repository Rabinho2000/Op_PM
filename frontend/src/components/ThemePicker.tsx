import { useState } from "react";
import { Popover, onOptionKeyDown } from "../pages/ProjectsClickupControls";
import { useTheme } from "../theme/ThemeContext";
import { LAYOUTS, LayoutId, PALETTES, PaletteId, readLayout, readPalette, setLayout, setPalette, ThemePreference } from "../theme/theme";
import Icon from "./Icon";
import "./ThemePicker.css";

// Botão «Aparência» da barra de topo: cada pessoa escolhe o modo (claro, escuro
// ou do sistema), a formatação e a paleta de cores. Fica guardado neste browser.

const MODES: { value: ThemePreference; label: string }[] = [
  { value: "light", label: "Claro" },
  { value: "dark", label: "Escuro" },
  { value: "system", label: "Sistema" },
];

export default function ThemePicker({ className = "" }: { className?: string }) {
  const { preference, effective, setPreference } = useTheme();
  const [palette, setPaletteState] = useState<PaletteId>(readPalette);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [layout, setLayoutState] = useState<LayoutId>(readLayout);

  function chooseLayout(id: LayoutId) {
    setLayout(id);
    setLayoutState(id);
  }

  function choose(id: PaletteId) {
    setPalette(id);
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
        onClick={(event) => setAnchor(anchor ? null : event.currentTarget)}
      >
        <Icon name="sun" size={16} />
        <span className="theme-picker__trigger-label">Aparência</span>
      </button>
      {anchor && (
        <Popover anchor={anchor} label="Aparência" onClose={() => setAnchor(null)}>
          <div className="theme-picker">
            <div className="cu-popover__title">Modo</div>
            <div className="segmented theme-picker__modes" role="group" aria-label="Modo">
              {MODES.map((mode) => (
                <button key={mode.value} type="button" aria-pressed={preference === mode.value} onClick={() => setPreference(mode.value)}>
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
    </>
  );
}
