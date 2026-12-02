// Estados de um marco de pagamento (lista de projetos e página do projeto).
// Cada marco percorre, com cliques sucessivos:
// por emitir → fatura emitida → pagamento recebido → por emitir.
import type { PaymentMilestoneCode, Project, ProjectPayments } from "../api/client";
import { PAYMENT_MILESTONE_ORDER } from "./labels";

export const EMPTY_PAYMENTS: ProjectPayments = {
  adjudicacao: false,
  entrada_obra: false,
  fim_obra: false,
  pos_entrega: false,
  certificado_final: false,
};

export type PaymentState = "none" | "invoiced" | "received";

export const PAYMENT_STATE_LABELS: Record<PaymentState, string> = {
  none: "fatura por emitir",
  invoiced: "fatura emitida",
  received: "pagamento recebido",
};

export const NEXT_PAYMENT_STATE: Record<PaymentState, PaymentState> = { none: "invoiced", invoiced: "received", received: "none" };

export const PAYMENT_STATE_CHANGE: Record<PaymentState, { invoiced?: boolean; received?: boolean }> = {
  invoiced: { invoiced: true },
  received: { received: true },
  none: { invoiced: false },
};

export function paymentFlags(state: PaymentState): { invoiced: boolean; received: boolean } {
  return { invoiced: state !== "none", received: state === "received" };
}

export function paymentStateOf(
  received: ProjectPayments,
  invoiced: ProjectPayments,
  milestone: PaymentMilestoneCode
): PaymentState {
  return received[milestone] ? "received" : invoiced[milestone] ? "invoiced" : "none";
}

/** Marcos desta obra: o 5.º («30 dias após entrega») só nas obras com essa parcela no contrato. */
export function projectMilestones(project: Pick<Project, "payment_milestones">): PaymentMilestoneCode[] {
  return project.payment_milestones ?? PAYMENT_MILESTONE_ORDER.filter((code) => code !== "pos_entrega");
}
