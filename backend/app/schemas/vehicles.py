"""Schemas da página Viaturas (docs/API_VEHICLES.md)."""
from __future__ import annotations

from typing import Annotated

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints

from app.services.vehicles import BookingStatus

ShortText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
VehicleId = Annotated[str, StringConstraints(min_length=1, max_length=64)]


class VehicleBookingRead(BaseModel):
    """O email do condutor nunca sai daqui: basta o nome e se é a própria pessoa."""

    id: str
    vehicle_id: str
    driver_name: str
    is_mine: bool
    start_at: AwareDatetime
    end_at: AwareDatetime
    destination: str
    status: BookingStatus


class VehicleRead(BaseModel):
    id: str
    name: str
    plate: str
    location: str
    range_km: int | None
    current: VehicleBookingRead | None
    next: VehicleBookingRead | None


class VehicleOverviewRead(BaseModel):
    office_location: str
    sample_data: bool
    vehicles: list[VehicleRead]


class _Body(BaseModel):
    model_config = ConfigDict(extra="forbid")


class VehicleBookingCreate(_Body):
    vehicle_id: VehicleId
    # Nulo = levar a viatura já.
    start_at: AwareDatetime | None = None
    end_at: AwareDatetime
    destination: ShortText


class VehicleBookingUpdate(_Body):
    vehicle_id: VehicleId
    start_at: AwareDatetime
    end_at: AwareDatetime
    destination: ShortText


class VehicleTripFinish(_Body):
    location: ShortText
    range_km: int = Field(ge=0, le=2000)
    note: Annotated[str, StringConstraints(strip_whitespace=True, max_length=1000)] = ""
