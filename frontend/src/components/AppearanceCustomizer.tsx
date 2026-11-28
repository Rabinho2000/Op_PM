// Janela «Personalizar aparência»: cada pessoa escolhe a sua visualização
// (modo, formatação, tipo de letra, tamanho do texto, paleta base e as cores
// principal e de estrutura). Aplica-se ao momento e fica guardada na conta.
import { useState } from "react";
import {
  AppearanceSettings,
  contrast,
  currentAppearance,
  deriveColorTokens,
  FONTS,
  PRIMARY_PRESETS,
  resetAppearance,
  STRUCTURE_PRESETS,
  updateAppearance,
} from "../theme/appearance";
import { LAYOUTS, PALETTES } from "../theme/theme";
import { useTheme } from "../theme/ThemeContext";
import { Modal } from "./ui";
import "./AppearanceCustomizer.css";

const MODES = [
  { value: "light", label: "Claro" },
  { value: "dark", label: "Escuro" },
  { value: "system", label: "Do sistema" },
] as const;

function ColorChoice({
  label,
  hint,
  presets,
  value,
  onChange,
}: {
  label: string;
  hint: string;
  presets: { label: string; color: string }[];
  value: string | null;
  onChange: (color: string | null) => void;
}) {
  const id = `ac-${label.replace(/\W+/g, "-").toLowerCase()}`;
  return (
    <fieldset className="ac-colors">
      <legend>{label}</legend>
      <p className="ac-hint">{hint}</p>
      <div className="ac-swatches" role="radiogroup" aria-label={label}>
        <button type="button" role="radio" aria-checked={value === null} className="ac-swatch ac-swatch--default" onClick={() => onChange(null)} title="Da paleta">
          <span>Paleta</span>
        </button>
        {presets.map((preset) => (
          <button
            key={preset.color}
            type="button"
            role="radio"
            aria-checked={value?.toLowerCase() === preset.color}
            aria-label={preset.label}
            title={preset.label}
            className="ac-swatch"
            style={{ background: preset.color }}
            onClick={() => onChange(preset.color)}
          />
        ))}
        <label className="ac-custom" htmlFor={id}>
          <input id={id} type="color" value={value ?? presets[0].color} onChange={(e) => onChange(e.target.value)} />
          <span>Outra cor</span>
        </label>
      </div>
    </fieldset>
  );
}

export default function AppearanceCustomizer({ onClose }: { onClose: () => void }) {
  const { effective } = useTheme();
  const [settings, setSettings] = useState<AppearanceSettings>(currentAppearance);

  function change(patch: Partial<AppearanceSettings>) {
    setSettings(updateAppearance(patch));
  }

  const derived = deriveColorTokens(settings.primary_color, settings.structure_color, effective === "dark" ? "dark" : "light");
  const structureBg = derived.vars["--sidebar-bg"];
  const structureText = derived.vars["--sidebar-active"];
  const lowStructure = structureBg && structureText && contrast(structureBg, structureText) < 4.5;

  return (
    <Modal
      title="Personalizar aparência"
      size="xl"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={async () => setSettings(await resetAppearance())}>
            Repor predefinição
          </button>
          <button type="button" className="btn btn--primary" onClick={onClose}>
            Concluído
          </button>
        </>
      }
    >
      <p className="ac-intro">As alterações aplicam-se já e ficam guardadas na sua conta, em qualquer computador ou telemóvel.</p>
      <div className="ac-grid">
        <div className="ac-column">
          <fieldset className="ac-section">
            <legend>Modo</legend>
            <div className="segmented" role="group" aria-label="Modo">
              {MODES.map((mode) => (
                <button key={mode.value} type="button" aria-pressed={settings.mode === mode.value} onClick={() => change({ mode: mode.value })}>
                  {mode.label}
                </button>
              ))}
            </div>
          </fieldset>

          <fieldset className="ac-section">
            <legend>Estilo de visualização</legend>
            <div className="ac-cards" role="radiogroup" aria-label="Estilo de visualização">
              {LAYOUTS.map((layout) => (
                <button
                  key={layout.id}
                  type="button"
                  role="radio"
                  aria-checked={settings.layout === layout.id}
                  className="ac-card"
                  onClick={() => change({ layout: layout.id })}
                >
                  <span className={`theme-picker__layout theme-picker__layout--${layout.id} ac-card__thumb`} aria-hidden="true">
                    <span />
                    <span />
                  </span>
                  <span className="ac-card__title">{layout.label}</span>
                  <span className="ac-card__desc">{layout.description}</span>
                </button>
              ))}
            </div>
          </fieldset>

          <fieldset className="ac-section">
            <legend>Tipo de letra</legend>
            <div className="ac-fonts" role="radiogroup" aria-label="Tipo de letra">
              {FONTS.map((font) => (
                <button
                  key={font.id}
                  type="button"
                  role="radio"
                  aria-checked={settings.font === font.id}
                  className="ac-font"
                  style={{ fontFamily: font.family }}
                  onClick={() => change({ font: font.id })}
                >
                  <span className="ac-font__sample">Aa 123</span>
                  <span>{font.label}</span>
                </button>
              ))}
            </div>
          </fieldset>

          <fieldset className="ac-section">
            <legend>Tamanho do texto</legend>
            <div className="segmented" role="group" aria-label="Tamanho do texto">
              <button type="button" aria-pressed={settings.text_size === "normal"} onClick={() => change({ text_size: "normal" })}>
                Normal
              </button>
              <button type="button" aria-pressed={settings.text_size === "grande"} onClick={() => change({ text_size: "grande" })}>
                Grande
              </button>
            </div>
          </fieldset>
        </div>

        <div className="ac-column">
          <fieldset className="ac-section">
            <legend>Esquema de cores base</legend>
            <div className="ac-palettes" role="radiogroup" aria-label="Esquema de cores base">
              {PALETTES.map((palette) => {
                const swatches = effective === "dark" ? palette.dark : palette.light;
                return (
                  <button
                    key={palette.id}
                    type="button"
                    role="radio"
                    aria-checked={settings.palette === palette.id}
                    className="ac-palette"
                    onClick={() => change({ palette: palette.id })}
                  >
                    <span className="theme-picker__swatches" aria-hidden="true">
                      {swatches.map((color, index) => (
                        <span key={index} style={{ background: color }} />
                      ))}
                    </span>
                    <span>{palette.label}</span>
                  </button>
                );
              })}
            </div>
          </fieldset>

          <ColorChoice
            label="Cor principal"
            hint="Botões principais, links, separadores ativos e seleção."
            presets={PRIMARY_PRESETS}
            value={settings.primary_color}
            onChange={(color) => change({ primary_color: color })}
          />
          <ColorChoice
            label="Cor de estrutura e contraste"
            hint="Menu lateral, barra de navegação e cabeçalhos das tabelas."
            presets={STRUCTURE_PRESETS}
            value={settings.structure_color}
            onChange={(color) => change({ structure_color: color })}
          />
          {(derived.adjusted || lowStructure) && (
            <p className="ac-hint ac-hint--note" role="status">
              Ajustámos ligeiramente o tom para o texto continuar fácil de ler.
            </p>
          )}

          <div className="ac-preview" aria-label="Pré-visualização">
            <div className="ac-preview__bar">
              <span className="ac-preview__item is-active">Projetos</span>
              <span className="ac-preview__item">Tarefas</span>
            </div>
            <div className="ac-preview__body">
              <span className="ac-preview__title">Instalação Sintética A</span>
              <span className="ac-preview__text">
                Texto normal com um <a href="#preview" onClick={(e) => e.preventDefault()}>link</a>.
              </span>
              <span className="ac-preview__actions">
                <span className="btn btn--primary btn--sm">Guardar</span>
                <span className="btn btn--sm">Cancelar</span>
                <span className="badge tone-brand">Construção</span>
              </span>
              <div className="ac-preview__table">
                <span>Tarefa</span>
                <span>Prazo</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </Modal>
  );
}
