import { describe, expect, it } from "vitest";
import { compareNatural } from "./naturalSort";

describe("compareNatural", () => {
  it("ordena dimensões numéricas e decimais escritos com vírgula ou ponto", () => {
    const names = ["10mm²", "16mm²", "1,5mm²", "2.5mm²", "2mm²"];
    expect(names.sort(compareNatural)).toEqual(["1,5mm²", "2mm²", "2.5mm²", "10mm²", "16mm²"]);
  });

  it("compara números em códigos de cabo sem perder os blocos de texto", () => {
    const names = ["4x1.5", "5x16", "3G2,5", "3G10", "3G2,5"];
    expect(names.sort(compareNatural)).toEqual(["3G2,5", "3G2,5", "3G10", "4x1.5", "5x16"]);
  });
});
