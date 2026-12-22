// Janela «Personalizar aparência»: cada pessoa escolhe a sua visualização
// (modo, formatação, tipos de letra, tamanho do texto, tema de base e cores).
// Trabalha num rascunho: vê-se logo em toda a app, mas só fica na conta com
// «Guardar»; «Cancelar» volta ao que estava.
import { FormEvent, ReactNode, useEffect, useId, useState } from "react";
import { errorMessage } from "../api/client";
import {
  AppearanceSettings,
  currentAppearance,
  CustomTheme,
  defaultAppearance,
  deriveThemeTokens,
  endPreview,
  FontId,
  FONTS,
  HeadingFontId,
  MAX_CUSTOM_THEMES,
  previewAppearance,
  PRIMARY_PRESETS,
  sameAppearance,
  saveAppearance,
  STRUCTURE_PRESETS,
  ThemeStyle,
  themeStyleOf,
} from "../theme/appearance";
import { EffectiveMode, ElementKey, ELEMENTS, emptyElementColors, emptyModeColors } from "../theme/elements";
import { BaseToken, baseColors } from "../theme/paletteBase";
import { LAYOUTS, PALETTES } from "../theme/theme";
import { useTheme } from "../theme/ThemeContext";
import AppearancePreview from "./AppearancePreview";
import ColorField from "./ColorField";
import { useToast } from "./Toast";
import { Alert, Modal } from "./ui";
import "./AppearanceCustomizer.css";

const MODES = [
  { value: "light", label: "Claro" },
  { value: "dark", label: "Escuro" },
  { value: "system", label: "Do sistema" },
] as const;

const TABS = [
  { id: "tema", label: "Tema" },
  { id: "cores", label: "Cores" },
  { id: "letra", label: "Letra" },
] as const;
type TabId = (typeof TABS)[number]["id"];

const MODE_NAME: Record<EffectiveMode, string> = { light: "claro", dark: "escuro" };

// Cor da paleta que cada elemento usa enquanto não tem cor própria.
const ELEMENT_BASE: Record<ElementKey, BaseToken> = {
  secondary: "text",
  page: "bg",
  sidebar: "sidebar-bg",
  topbar: "surface",
  card: "surface",
  table_head: "table-head-bg",
  table: "surface",
  button: "brand-fill",
  text: "text",
  text_muted: "text-muted",
  border: "border",
  active: "brand",
  hover: "surface-2",
};

const ADJUSTED_NOTE = "Tom ajustado para o texto continuar fácil de ler.";

function newThemeId(themes: CustomTheme[]): string {
  const ids = new Set(themes.map((theme) => theme.id));
  let index = themes.length + 1;
  while (ids.has(`tema-${index}`)) index += 1;
  return `tema-${index}`;
}

function ColorChoice({
  label,
  hint,
  presets,
  value,
  fallback,
  onChange,
}: {
  label: string;
  hint: string;
  presets: { label: string; color: string }[];
  value: string | null;
  fallback: string;
  onChange: (color: string | null) => void;
}) {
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
            aria-checked={value === preset.color}
            aria-label={preset.label}
            title={preset.label}
            className="ac-swatch"
            style={{ background: preset.color }}
            onClick={() => onChange(preset.color)}
          />
        ))}
      </div>
      <ColorField label={`Outra ${label.toLocaleLowerCase("pt-PT")}`} value={value} fallback={fallback} emptyLabel="Da paleta" onChange={onChange} />
    </fieldset>
  );
}

function FontChoice<T extends FontId | HeadingFontId>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly { id: T; label: string; family: string }[];
  value: T;
  onChange: (font: T) => void;
}) {
  return (
    <fieldset className="ac-section">
      <legend>{label}</legend>
      <div className="ac-fonts" role="radiogroup" aria-label={label}>
        {options.map((font) => (
          <button
            key={font.id}
            type="button"
            role="radio"
            aria-checked={value === font.id}
            className="ac-font"
            style={{ fontFamily: font.family }}
            onClick={() => onChange(font.id)}
          >
            <span className="ac-font__sample">Aa 123</span>
            <span>{font.label}</span>
          </button>
        ))}
      </div>
    </fieldset>
  );
}

function MyThemes({
  settings,
  onApply,
  onChange,
}: {
  settings: AppearanceSettings;
  onApply: (style: ThemeStyle) => void;
  onChange: (themes: CustomTheme[]) => void;
}) {
  const nameId = useId();
  const [name, setName] = useState("");
  const themes = settings.custom_themes;
  const trimmed = name.trim();
  const existing = themes.find((theme) => theme.name.toLocaleLowerCase("pt-PT") === trimmed.toLocaleLowerCase("pt-PT"));
  const full = themes.length >= MAX_CUSTOM_THEMES && !existing;
  const style = themeStyleOf(settings);

  function store(event: FormEvent) {
    event.preventDefault();
    if (!trimmed || full) return;
    if (existing) onChange(themes.map((theme) => (theme.id === existing.id ? { id: theme.id, name: theme.name, ...style } : theme)));
    else onChange([...themes, { id: newThemeId(themes), name: trimmed, ...style }]);
    setName("");
  }

  return (
    <fieldset className="ac-section">
      <legend>Os meus temas</legend>
      <p className="ac-hint">Junta o esquema de base, as cores e as letras que escolheu. Só ficam na conta depois de «Guardar».</p>
      {themes.length > 0 && (
        <ul className="ac-themes">
          {themes.map((theme) => {
            const current = JSON.stringify(themeStyleOf(theme)) === JSON.stringify(style);
            const base = PALETTES.find((palette) => palette.id === theme.palette);
            return (
              <li key={theme.id} className="ac-theme">
                <span className="ac-theme__swatches" aria-hidden="true">
                  {[theme.structure_color ?? base?.light[1], theme.primary_color ?? base?.light[3], theme.colors.light.page ?? base?.light[0]].map((color, index) => (
                    <span key={index} style={{ background: color }} />
                  ))}
                </span>
                <span className="ac-theme__name">
                  {theme.name}
                  {current && <span className="muted small"> · em uso</span>}
                </span>
                <button type="button" className="btn btn--sm" disabled={current} aria-label={`Usar o tema ${theme.name}`} onClick={() => onApply(themeStyleOf(theme))}>
                  Usar
                </button>
                <button
                  type="button"
                  className="btn btn--sm btn--ghost"
                  aria-label={`Apagar o tema ${theme.name}`}
                  onClick={() => onChange(themes.filter((other) => other.id !== theme.id))}
                >
                  Apagar
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <form className="ac-theme-form" onSubmit={store}>
        <label className="sr-only" htmlFor={nameId}>
          Nome do tema
        </label>
        <input id={nameId} className="input" maxLength={40} placeholder="Nome do tema" value={name} onChange={(event) => setName(event.target.value)} />
        <button type="submit" className="btn" disabled={!trimmed || full}>
          {existing ? "Substituir tema" : "Criar tema"}
        </button>
      </form>
      {full && <p className="ac-hint ac-hint--note">Já tem {MAX_CUSTOM_THEMES} temas: apague um para criar outro.</p>}
    </fieldset>
  );
}

export default function AppearanceCustomizer({ onClose }: { onClose: () => void }) {
  const { effective } = useTheme();
  const { notify } = useToast();
  const [saved] = useState<AppearanceSettings>(currentAppearance);
  const [settings, setSettings] = useState<AppearanceSettings>(saved);
  // Modo cujas cores se estão a escolher; não muda o modo preferido da pessoa.
  const [editMode, setEditMode] = useState<EffectiveMode | null>(null);
  const [tab, setTab] = useState<TabId>("tema");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const tabsId = useId();

  useEffect(() => {
    previewAppearance({ ...settings, mode: editMode ?? settings.mode });
  }, [settings, editMode]);
  // Se a janela desaparecer sem guardar (fechar, mudar de página), nada fica.
  useEffect(() => endPreview, []);

  const change = (patch: Partial<AppearanceSettings>) => {
    setLeaving(false);
    setSettings((current) => ({ ...current, ...patch }));
  };
  const dirty = !sameAppearance(settings, saved);
  const derived = deriveThemeTokens(settings, effective, settings.layout);
  const other: EffectiveMode = effective === "light" ? "dark" : "light";
  const elementColors = settings.colors[effective];
  const base = baseColors(settings.palette, effective);
  const hasElementColors = Object.values(elementColors).some(Boolean);
  const hasAnyColor =
    settings.primary_color !== null ||
    settings.structure_color !== null ||
    hasElementColors ||
    Object.values(settings.colors[other]).some(Boolean);

  const paletteColor = (key: ElementKey) => {
    const token = ELEMENT_BASE[key];
    return deriveThemeTokens({ ...settings, colors: emptyModeColors() }, effective, settings.layout).vars[`--${token}`] ?? base[token];
  };

  function requestClose() {
    if (dirty && !leaving) setLeaving(true);
    else onClose();
  }

  async function save() {
    setSaving(true);
    setError(null);
    try {
      await saveAppearance(settings);
      notify("Aparência guardada na sua conta.", "success");
      onClose();
    } catch (reason) {
      setError(errorMessage(reason, "Não foi possível guardar a aparência. As alterações continuam aqui: tente outra vez."));
      setSaving(false);
    }
  }

  const panels: Record<TabId, ReactNode> = {
    tema: (
      <>
        <fieldset className="ac-section">
          <legend>Modo</legend>
          <div className="segmented" role="group" aria-label="Modo">
            {MODES.map((mode) => (
              <button
                key={mode.value}
                type="button"
                aria-pressed={settings.mode === mode.value}
                onClick={() => {
                  setEditMode(null);
                  change({ mode: mode.value });
                }}
              >
                {mode.label}
              </button>
            ))}
          </div>
        </fieldset>

        <fieldset className="ac-section">
          <legend>Esquema de cores base</legend>
          <p className="ac-hint">Ponto de partida: as cores que escolher em «Cores» ficam por cima.</p>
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

        <MyThemes settings={settings} onApply={change} onChange={(custom_themes) => change({ custom_themes })} />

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
      </>
    ),
    cores: (
      <>
        <ColorChoice
          label="Cor principal"
          hint="Botões principais, links, separadores ativos e seleção, nos dois modos."
          presets={PRIMARY_PRESETS}
          value={settings.primary_color}
          fallback={base["brand-fill"]}
          onChange={(primary_color) => change({ primary_color })}
        />
        <ColorChoice
          label="Cor de estrutura e contraste"
          hint="Menu lateral, barra de navegação e cabeçalhos das tabelas, nos dois modos."
          presets={STRUCTURE_PRESETS}
          value={settings.structure_color}
          fallback={base["sidebar-bg"]}
          onChange={(structure_color) => change({ structure_color })}
        />
        {derived.sharedAdjusted && (
          <p className="ac-hint ac-hint--note" role="status">
            Ajustámos ligeiramente o tom para o texto continuar fácil de ler.
          </p>
        )}

        <fieldset className="ac-section">
          <legend>Cor de cada elemento</legend>
          <p className="ac-hint">O modo claro e o modo escuro têm cores separadas. Estas cores valem mais do que as de cima.</p>
          <div className="segmented" role="group" aria-label="Modo a editar">
            {(["light", "dark"] as const).map((mode) => (
              <button key={mode} type="button" aria-pressed={effective === mode} onClick={() => setEditMode(mode)}>
                Modo {MODE_NAME[mode]}
              </button>
            ))}
          </div>
          <div className="ac-elements">
            {ELEMENTS.map(({ key, label, hint }) => (
              <ColorField
                key={`${effective}-${key}`}
                label={label}
                hint={hint}
                value={elementColors[key]}
                fallback={paletteColor(key)}
                emptyLabel="Do tema"
                note={derived.adjusted.includes(key) ? ADJUSTED_NOTE : null}
                onChange={(color) => change({ colors: { ...settings.colors, [effective]: { ...elementColors, [key]: color } } })}
              />
            ))}
          </div>
          <div className="ac-element-actions">
            <button
              type="button"
              className="btn btn--sm"
              disabled={!hasElementColors}
              title={`No modo ${MODE_NAME[other]}, os fundos são ajustados para o texto se ler`}
              onClick={() => change({ colors: { ...settings.colors, [other]: { ...elementColors } } })}
            >
              Copiar para o modo {MODE_NAME[other]}
            </button>
            <button
              type="button"
              className="btn btn--sm btn--ghost"
              disabled={!hasElementColors}
              onClick={() => change({ colors: { ...settings.colors, [effective]: emptyElementColors() } })}
            >
              Limpar modo {MODE_NAME[effective]}
            </button>
            <button
              type="button"
              className="btn btn--sm btn--ghost"
              disabled={!hasAnyColor}
              onClick={() => change({ primary_color: null, structure_color: null, colors: emptyModeColors() })}
            >
              Voltar às cores do tema
            </button>
          </div>
        </fieldset>
      </>
    ),
    letra: (
      <>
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
        <FontChoice<FontId> label="Letra do texto geral" options={FONTS} value={settings.font} onChange={(font) => change({ font })} />
        <FontChoice<HeadingFontId>
          label="Letra dos títulos"
          options={[{ id: "igual", label: "Igual ao texto", family: "var(--font)" }, ...FONTS]}
          value={settings.heading_font}
          onChange={(heading_font) => change({ heading_font })}
        />
      </>
    ),
  };

  return (
    <Modal
      title="Personalizar aparência"
      size="xl"
      onClose={requestClose}
      footer={
        leaving ? (
          <>
            <span className="ac-leaving" role="alert">
              Tem alterações por guardar.
            </span>
            <button type="button" className="btn" onClick={() => setLeaving(false)}>
              Continuar a editar
            </button>
            <button type="button" className="btn btn--danger" onClick={onClose}>
              Sair sem guardar
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="btn btn--ghost ac-reset"
              disabled={saving}
              title="Volta ao aspeto original da app. Os seus temas não se apagam."
              onClick={() => {
                setEditMode(null);
                change({ ...defaultAppearance(), custom_themes: settings.custom_themes });
              }}
            >
              Repor predefinição
            </button>
            <button type="button" className="btn" onClick={onClose}>
              Cancelar
            </button>
            <button type="button" className="btn btn--primary" disabled={saving || !dirty} onClick={() => void save()}>
              {saving ? "A guardar…" : "Guardar"}
            </button>
          </>
        )
      }
    >
      {error && <Alert tone="danger">{error}</Alert>}
      <p className="ac-intro">Só muda a sua conta. Vê-se logo em toda a app; ao guardar, fica em qualquer computador ou telemóvel.</p>
      <div className="ac-grid">
        <div>
          <div className="tabs ac-tabs" role="tablist" aria-label="Personalização">
            {TABS.map(({ id, label }) => (
              <button
                key={id}
                type="button"
                role="tab"
                id={`${tabsId}-${id}`}
                aria-controls={`${tabsId}-panel`}
                aria-selected={tab === id}
                tabIndex={tab === id ? 0 : -1}
                className="tab"
                onClick={() => setTab(id)}
                onKeyDown={(event) => {
                  const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
                  if (!step) return;
                  event.preventDefault();
                  const next = TABS[(TABS.findIndex((item) => item.id === id) + step + TABS.length) % TABS.length].id;
                  setTab(next);
                  document.getElementById(`${tabsId}-${next}`)?.focus();
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="ac-column" role="tabpanel" id={`${tabsId}-panel`} aria-labelledby={`${tabsId}-${tab}`}>
            {panels[tab]}
          </div>
        </div>
        <AppearancePreview />
      </div>
    </Modal>
  );
}
