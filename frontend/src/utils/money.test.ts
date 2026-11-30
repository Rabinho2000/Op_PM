import { describe, expect, it } from "vitest";
import { formatEur, parseEurInput } from "./money";

describe("parseEurInput", () => {
  it("aceita formatos portugueses e internacionais", () => {
    expect(parseEurInput("12 500,4")).toBe("12500.40");
    expect(parseEurInput("12.500,40 €")).toBe("12500.40");
    expect(parseEurInput("12500.4")).toBe("12500.40");
    expect(parseEurInput("007")).toBe("7.00");
    expect(parseEurInput("")).toBeNull();
  });
  it("recusa valores inválidos e negativos sem allowNegative", () => {
    expect(parseEurInput("abc")).toBeUndefined();
    expect(parseEurInput("1,234")).toBeUndefined();
    expect(parseEurInput("-150,00")).toBeUndefined();
  });
  it("aceita notas de crédito com allowNegative", () => {
    expect(parseEurInput("-150,5", { allowNegative: true })).toBe("-150.50");
  });
  it("formata com separador de milhares", () => {
    expect(formatEur("7859.5")).toMatch(/7\s859,50\s€/);
    expect(formatEur(null)).toBe("—");
  });
});
