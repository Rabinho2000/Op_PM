import { useState } from "react";
import { PaymentMilestoneCode, Project, setProjectPaymentState } from "../api/client";
import { Alert, Card } from "./ui";
import { PAYMENT_MILESTONE_LABELS, PAYMENT_MILESTONE_ORDER } from "../utils/labels";
import { errorDetail } from "../utils/errors";
import {
  EMPTY_PAYMENTS,
  NEXT_PAYMENT_STATE,
  PAYMENT_STATE_CHANGE,
  PAYMENT_STATE_LABELS,
  PaymentState,
  paymentFlags,
  paymentStateOf,
} from "../utils/payments";
import "../pages/ProjectsClickupView.css";

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Marcos de pagamento da obra com os mesmos círculos da lista de projetos:
 * vazio = fatura por emitir, meio = fatura emitida, cheio = pagamento recebido. */
export default function ProjectPaymentsCard({
  project,
  onProjectChanged,
}: {
  project: Project;
  onProjectChanged: (project: Project) => void;
}) {
  const [busy, setBusy] = useState<PaymentMilestoneCode | null>(null);
  const [error, setError] = useState<string | null>(null);
  const received = project.payments ?? EMPTY_PAYMENTS;
  const invoiced = project.payment_invoices ?? EMPTY_PAYMENTS;
  const canEdit = project.can_edit_payments === true;

  const withState = (milestone: PaymentMilestoneCode, flags: { invoiced: boolean; received: boolean }): Project => ({
    ...project,
    payments: { ...received, [milestone]: flags.received },
    payment_invoices: { ...invoiced, [milestone]: flags.invoiced },
  });

  async function advance(milestone: PaymentMilestoneCode) {
    if (busy) return;
    const previous = paymentStateOf(received, invoiced, milestone);
    const next: PaymentState = NEXT_PAYMENT_STATE[previous];
    setBusy(milestone);
    setError(null);
    onProjectChanged(withState(milestone, paymentFlags(next)));
    try {
      const saved = await setProjectPaymentState(project.id, milestone, PAYMENT_STATE_CHANGE[next]);
      onProjectChanged(withState(milestone, { invoiced: saved.invoiced, received: saved.received }));
    } catch (reason) {
      onProjectChanged(withState(milestone, paymentFlags(previous)));
      setError(errorDetail(reason, "Não foi possível guardar o marco de pagamento."));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card title="Pagamentos" icon="checkCircle">
      <ul className="list">
        {PAYMENT_MILESTONE_ORDER.map((milestone) => {
          const state = paymentStateOf(received, invoiced, milestone);
          const name = PAYMENT_MILESTONE_LABELS[milestone];
          const label = `${name}: ${PAYMENT_STATE_LABELS[state]}`;
          const className = `cu-pay__dot cu-pay__dot--${state}${busy === milestone ? " cu-pay__dot--busy" : ""}`;
          const content = state === "received" ? "✓" : "";
          return (
            <li key={milestone} className="list__item">
              <div className="list__main payment-row">
                {canEdit ? (
                  <button
                    type="button"
                    className={className}
                    aria-label={label}
                    title={`Clique para passar a «${PAYMENT_STATE_LABELS[NEXT_PAYMENT_STATE[state]]}»`}
                    disabled={busy !== null}
                    onClick={() => void advance(milestone)}
                  >
                    {content}
                  </button>
                ) : (
                  <span className={className} role="img" aria-label={label}>
                    {content}
                  </span>
                )}
                <span className="payment-row__text">
                  <span className="list__title">{name}</span>
                  <span className={`small payment-row__state payment-row__state--${state}`}>
                    {capitalize(PAYMENT_STATE_LABELS[state])}
                  </span>
                </span>
              </div>
            </li>
          );
        })}
      </ul>
      <p className="small muted payment-legend">
        {canEdit ? "Clique no círculo para passar ao estado seguinte. " : ""}Vazio: fatura por emitir · meio: fatura emitida ·
        cheio: pagamento recebido.
      </p>
      {error && <Alert tone="danger" title="Pagamento não atualizado">{error}</Alert>}
    </Card>
  );
}
