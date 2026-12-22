"""Payment milestones of a project: invoice issued and payment received.

Invariant (kept by the service): a received milestone is always invoiced.
"""
from __future__ import annotations

import datetime as dt
import uuid

from sqlalchemy import Boolean, DateTime, ForeignKey, String, UniqueConstraint, text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db import Base, GUID
from app.models.base import UUIDPk
from app.models.constraints import vocabulary_check
from app.models.people import Person

PAYMENT_MILESTONES: tuple[str, ...] = (
    "adjudicacao",
    "entrada_obra",
    "fim_obra",
    "pos_entrega",
    "certificado_final",
)

# Marcos que só existem em alguns contratos (ex.: «15 % decorridos 30 dias
# após a entrega da Obra»): só aparecem nas obras com % definida para eles.
OPTIONAL_PAYMENT_MILESTONES: frozenset[str] = frozenset({"pos_entrega"})
BASE_PAYMENT_MILESTONES: tuple[str, ...] = tuple(m for m in PAYMENT_MILESTONES if m not in OPTIONAL_PAYMENT_MILESTONES)
# Dias depois da entrega ao cliente em que o marco `pos_entrega` pode ser faturado.
POST_DELIVERY_DAYS = 30

PAYMENT_MILESTONE_LABELS: dict[str, str] = {
    "adjudicacao": "Adjudicação",
    "entrada_obra": "Entrada de Obra",
    "fim_obra": "Fim de Obra",
    "pos_entrega": "30 dias após entrega",
    "certificado_final": "Certificado final",
}


class ProjectPaymentMilestone(UUIDPk, Base):
    __tablename__ = "project_payment_milestones"
    __table_args__ = (
        vocabulary_check("milestone", PAYMENT_MILESTONES, name="ck_project_payment_milestone_code"),
        UniqueConstraint("project_id", "milestone", name="uq_project_payment_milestone"),
    )

    project_id: Mapped[uuid.UUID] = mapped_column(
        GUID(), ForeignKey("projects.id", ondelete="CASCADE", name="fk_project_payment_project"), nullable=False, index=True
    )
    milestone: Mapped[str] = mapped_column(String(32), nullable=False)
    received: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=text("false"))
    marked_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    marked_by_person_id: Mapped[uuid.UUID | None] = mapped_column(
        GUID(), ForeignKey("people.id", ondelete="SET NULL", name="fk_project_payment_marked_by"), nullable=True
    )

    invoiced: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=text("false"))
    invoiced_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    invoiced_by_person_id: Mapped[uuid.UUID | None] = mapped_column(
        GUID(), ForeignKey("people.id", ondelete="SET NULL", name="fk_project_payment_invoiced_by"), nullable=True
    )

    marked_by_person: Mapped[Person | None] = relationship(lazy="joined", foreign_keys=[marked_by_person_id])
    invoiced_by_person: Mapped[Person | None] = relationship(lazy="joined", foreign_keys=[invoiced_by_person_id])
