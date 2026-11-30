// Valores monetários vindos da API como texto decimal ("1234.50").

// "always": o pt-PT, por omissão, não agrupa milhares em números de 4 dígitos (7859,50).
const EUR = new Intl.NumberFormat("pt-PT", { style: "currency", currency: "EUR", useGrouping: "always" } as unknown as Intl.NumberFormatOptions);

export function formatEur(value: string | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  const number = Number(value);
  return Number.isFinite(number) ? EUR.format(number) : "—";
}

/** "12 500,4" / "12500.40" / "12.500,40" → "12500.40". `null` se vazio; `undefined` se inválido. */
export function parseEurInput(text: string): string | null | undefined {
  let cleaned = text.replace(/[\s €]/g, "");
  if (cleaned === "") return null;
  if (cleaned.includes(",")) {
    // Formato português: pontos são milhares, vírgula é a decimal.
    cleaned = cleaned.replace(/\./g, "").replace(",", ".");
  }
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return undefined;
  // Sem passar por número (evita arredondamentos binários).
  const [units, cents = ""] = cleaned.split(".");
  return `${units.replace(/^0+(?=\d)/, "")}.${cents.padEnd(2, "0")}`;
}

/** Valor da API para mostrar num campo de edição ("12500.40" → "12500,40"). */
export function eurInputValue(value: string | null): string {
  return value === null ? "" : value.replace(".", ",");
}
