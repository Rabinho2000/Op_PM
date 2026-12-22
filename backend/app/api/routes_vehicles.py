"""API das viaturas partilhadas (docs/API_VEHICLES.md)."""
from __future__ import annotations

import datetime as dt

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import JSONResponse

from app.schemas.vehicles import (
    VehicleBookingCreate,
    VehicleBookingRead,
    VehicleBookingUpdate,
    VehicleOverviewRead,
    VehicleRead,
    VehicleTripFinish,
)
from app.security.guards import require_permission
from app.security.perm import Perm
from app.security.permissions import AuthContext
from app.services import vehicles as service
from app.services.vehicles import Booking, Driver, VehicleSource, get_vehicle_source
from app.utils.timezones import LISBON_TZ

router = APIRouter(prefix="/api/vehicles", tags=["vehicles"])

MAX_RANGE_DAYS = 62

require_vehicles = require_permission(Perm.VEHICLE_USE, detail="Sem permissão para usar as viaturas.")

_STATUS_BY_ERROR: list[tuple[type[service.VehicleError], int]] = [
    (service.VehicleNotFound, 404),
    (service.VehicleForbidden, 403),
    (service.VehicleConflict, 409),
    (service.VehicleSourceUnavailable, 503),
    (service.VehicleError, 422),
]


def vehicle_error_handler(_request: Request, exc: Exception) -> JSONResponse:
    status = next(code for kind, code in _STATUS_BY_ERROR if isinstance(exc, kind))
    return JSONResponse(status_code=status, content={"detail": str(exc)})


def get_now() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


def get_driver(ctx: AuthContext = Depends(require_vehicles)) -> Driver:
    return Driver(email=ctx.user.email, name=ctx.user.person.display_name)


def _read(booking: Booking, driver: Driver) -> VehicleBookingRead:
    return VehicleBookingRead(
        id=booking.id,
        vehicle_id=booking.vehicle_id,
        driver_name=booking.driver_name,
        is_mine=booking.belongs_to(driver),
        start_at=booking.start_at,
        end_at=booking.end_at,
        destination=booking.destination,
        status=booking.status,
    )


@router.get("", response_model=VehicleOverviewRead)
def overview(
    driver: Driver = Depends(get_driver),
    source: VehicleSource = Depends(get_vehicle_source),
    now: dt.datetime = Depends(get_now),
) -> VehicleOverviewRead:
    around = source.current_and_next(now)
    rows = []
    for vehicle in source.list_vehicles():
        current, upcoming = around.get(vehicle.id, (None, None))
        rows.append(
            VehicleRead(
                id=vehicle.id,
                name=vehicle.name,
                plate=vehicle.plate,
                location=vehicle.location,
                range_km=vehicle.range_km,
                current=_read(current, driver) if current else None,
                next=_read(upcoming, driver) if upcoming else None,
            )
        )
    return VehicleOverviewRead(
        office_location=source.office_location, sample_data=source.sample_data, vehicles=rows
    )


@router.get("/bookings", response_model=list[VehicleBookingRead])
def list_bookings(
    from_date: dt.date = Query(alias="from"),
    to_date: dt.date = Query(alias="to"),
    driver: Driver = Depends(get_driver),
    source: VehicleSource = Depends(get_vehicle_source),
) -> list[VehicleBookingRead]:
    """Reservas de todas as viaturas entre dois dias, ambos incluídos (hora de Lisboa)."""
    if not 0 <= (to_date - from_date).days < MAX_RANGE_DAYS:
        raise HTTPException(status_code=422, detail=f"O intervalo tem de ter entre 1 e {MAX_RANGE_DAYS} dias.")
    start = dt.datetime.combine(from_date, dt.time.min, LISBON_TZ)
    end = dt.datetime.combine(to_date + dt.timedelta(days=1), dt.time.min, LISBON_TZ)
    return [_read(booking, driver) for booking in source.list_bookings(start, end)]


@router.post("/bookings", response_model=VehicleBookingRead, status_code=201)
def create_booking(
    body: VehicleBookingCreate,
    driver: Driver = Depends(get_driver),
    source: VehicleSource = Depends(get_vehicle_source),
    now: dt.datetime = Depends(get_now),
) -> VehicleBookingRead:
    return _read(service.create_booking(source, driver, **body.model_dump(), now=now), driver)


@router.patch("/bookings/{booking_id}", response_model=VehicleBookingRead)
def update_booking(
    booking_id: str,
    body: VehicleBookingUpdate,
    driver: Driver = Depends(get_driver),
    source: VehicleSource = Depends(get_vehicle_source),
    now: dt.datetime = Depends(get_now),
) -> VehicleBookingRead:
    return _read(service.update_booking(source, driver, booking_id, **body.model_dump(), now=now), driver)


@router.delete("/bookings/{booking_id}", status_code=204)
def release_booking(
    booking_id: str,
    driver: Driver = Depends(get_driver),
    source: VehicleSource = Depends(get_vehicle_source),
) -> None:
    service.release_booking(source, driver, booking_id)


@router.post("/bookings/{booking_id}/start", response_model=VehicleBookingRead)
def start_trip(
    booking_id: str,
    driver: Driver = Depends(get_driver),
    source: VehicleSource = Depends(get_vehicle_source),
    now: dt.datetime = Depends(get_now),
) -> VehicleBookingRead:
    return _read(service.start_trip(source, driver, booking_id, now=now), driver)


@router.post("/bookings/{booking_id}/finish", response_model=VehicleBookingRead)
def finish_trip(
    booking_id: str,
    body: VehicleTripFinish,
    driver: Driver = Depends(get_driver),
    source: VehicleSource = Depends(get_vehicle_source),
    now: dt.datetime = Depends(get_now),
) -> VehicleBookingRead:
    return _read(service.finish_trip(source, driver, booking_id, **body.model_dump(), now=now), driver)
