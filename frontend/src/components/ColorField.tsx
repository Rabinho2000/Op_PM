import { useEffect, useId, useState } from "react";
import { parseHex } from "../theme/color";
import "./ColorField.css";

/** Cor por seletor ou por código HEX. `null` = sem escolha (usa `fallback`). */
export default function ColorField({
  label,
  hint,
  value,
  fallback,
  emptyLabel,
  note,
  onChange,
  required = false,
}: {
  label: string;
  hint?: string;
  value: string | null;
  /** Cor que se vê no seletor enquanto não há escolha. */
  fallback: string;
  emptyLabel: string;
  /** Aviso por baixo do campo (por exemplo, cor ajustada). */
  note?: string | null;
  onChange: (color: string | null) => void;
  required?: boolean;
}) {
  const id = useId();
  const [text, setText] = useState(value ?? "");
  const invalid = text.trim() !== "" && parseHex(text) === null;

  // O valor também muda por fora: seletor, predefinições, repor.
  useEffect(() => {
    setText((current) => (parseHex(current) === value ? current : value ?? ""));
  }, [value]);

  function type(next: string) {
    setText(next);
    if (next.trim() === "") {
      if (!required) onChange(null);
      return;
    }
    const color = parseHex(next);
    // «#abc» só conta ao sair do campo: a meio de «#abcdef» ainda não é a cor final.
    if (color && next.trim().replace("#", "").length === 6) onChange(color);
  }

  function leave() {
    const color = parseHex(text);
    if (color) {
      setText(color);
      if (color !== value) onChange(color);
    } else if (required && text.trim() === "") setText(value ?? "");
  }

  const describedBy = [hint && `${id}-hint`, invalid && `${id}-error`, note && `${id}-note`].filter(Boolean).join(" ") || undefined;
  return (
    <div className="color-field" role="group" aria-labelledby={`${id}-label`}>
      <div className="color-field__text">
        <span id={`${id}-label`} className="color-field__label">
          {label}
        </span>
        {hint && (
          <span id={`${id}-hint`} className="color-field__hint">
            {hint}
          </span>
        )}
      </div>
      <div className="color-field__controls">
        <input
          type="color"
          className="color-field__picker"
          aria-label={`${label}: escolher cor`}
          value={value ?? fallback}
          onChange={(event) => onChange(event.target.value)}
        />
        <input
          type="text"
          className="input color-field__hex"
          aria-label={`${label}: código HEX`}
          aria-invalid={invalid}
          aria-describedby={describedBy}
          placeholder={emptyLabel}
          maxLength={7}
          spellCheck={false}
          autoComplete="off"
          value={text}
          onChange={(event) => type(event.target.value)}
          onBlur={leave}
        />
        {!required && (
          <button type="button" className="btn btn--sm btn--ghost" disabled={value === null && text === ""} onClick={() => { setText(""); onChange(null); }} aria-label={`${label}: repor`}>
            Repor
          </button>
        )}
      </div>
      {invalid && (
        <span id={`${id}-error`} className="color-field__error" role="alert">
          Use um código como #1e7a4b.
        </span>
      )}
      {note && !invalid && (
        <span id={`${id}-note`} className="color-field__note" role="status">
          {note}
        </span>
      )}
    </div>
  );
}
