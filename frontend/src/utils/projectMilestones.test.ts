import { describe, expect, it } from "vitest";
import { projectMilestones } from "./payments";

describe("marcos de pagamento de uma obra", () => {
  it("sem indicação do servidor: os 4 marcos de sempre", () => {
    expect(projectMilestones({})).toEqual(["adjudicacao", "entrada_obra", "fim_obra", "certificado_final"]);
  });
  it("com a parcela de 30 dias após entrega no contrato: 5 marcos, pela ordem do servidor", () => {
    const five = ["adjudicacao", "entrada_obra", "fim_obra", "pos_entrega", "certificado_final"] as const;
    expect(projectMilestones({ payment_milestones: [...five] })).toEqual([...five]);
  });
});
