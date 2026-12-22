"""HTTP schemas for project payment milestones."""
from __future__ import annotations

import datetime as dt

from pydantic import BaseModel, ConfigDict, StrictBool, model_validator


class ProjectPaymentMilestoneRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    milestone: str
    label: str
    # Fatura emitida ao cliente; `received` implica sempre `invoiced`.
    invoiced: bool
    invoiced_at: dt.datetime | None
    invoiced_by: str | None
    received: bool
    marked_at: dt.datetime | None
    marked_by: str | None


class ProjectPaymentMilestoneUpdate(BaseModel):
    """Pelo menos um dos campos. Marcar `received` marca também `invoiced`;
    desmarcar `invoiced` desmarca também `received`."""

    model_config = ConfigDict(extra="forbid")

    received: StrictBool | None = None
    invoiced: StrictBool | None = None

    @model_validator(mode="after")
    def _consistent(self) -> ProjectPaymentMilestoneUpdate:
        if self.received is None and self.invoiced is None:
            raise ValueError("Indique 'invoiced' e/ou 'received'.")
        if self.received is True and self.invoiced is False:
            raise ValueError("Um pagamento recebido tem sempre a fatura emitida.")
        return self
