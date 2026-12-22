"""Fonte de viaturas da versão beta: em memória e com dados de exemplo.

Serve para experimentar a página antes de existir a ligação ao bot de Telegram.
Nada do que se faz aqui reserva um carro a sério: `sample_data` faz a página
avisar disso. Perde tudo ao reiniciar e não é partilhada entre processos.
"""
from __future__ import annotations

import datetime as dt
import threading
import uuid
from dataclasses import replace

from app.services.vehicles import (
    STATUS_ACTIVE,
    STATUS_BOOKED,
    STATUS_DONE,
    Booking,
    BookingStatus,
    Driver,
    Vehicle,
    VehicleConflict,
    VehicleNotFound,
)
from app.utils.timezones import LISBON_TZ

OFFICE = "Garagem do escritório"

_VEHICLES = [
    Vehicle("duster", "Dacia Duster", "AA-00-01", OFFICE, 320),
    Vehicle("transit", "Ford Transit", "AA-00-02", OFFICE, 450),
    Vehicle("corsa", "Opel Corsa", "AA-00-03", OFFICE, 300),
    Vehicle("tesla", "Tesla Model 3", "AA-00-04", OFFICE, 410),
]

# (viatura, condutor, dia e hora de início, dia e hora de fim, destino); dias contados a partir de hoje.
_SAMPLE = [
    ("duster", "Condutor A", -1, 9, -1, 18, "Leiria"),
    ("corsa", "Condutor B", -1, 9, -1, 13, "Sintra"),
    ("corsa", "Condutor C", -1, 14, -1, 18, "Loures"),
    ("transit", "Condutor D", 0, 0, 1, 18, "Braga"),
    ("corsa", "Condutor A", 1, 9, 1, 13, "Mafra"),
    ("corsa", "Condutor B", 1, 14, 1, 18, "Cascais"),
    ("duster", "Condutor B", 2, 9, 2, 13, "Santarém"),
    ("tesla", "Condutor C", 3, 8, 3, 17, "Coimbra"),
    ("transit", "Condutor D", 6, 8, 8, 18, "Porto"),
]


class SampleVehicleSource:
    office_location = OFFICE
    sample_data = True

    def __init__(self, *, now: dt.datetime, sample: bool = True) -> None:
        self._lock = threading.Lock()
        self._vehicles = {vehicle.id: vehicle for vehicle in _VEHICLES}
        self._bookings: dict[str, Booking] = {}
        if sample:
            self._add_sample(now.astimezone(LISBON_TZ))

    def _add_sample(self, now: dt.datetime) -> None:
        def moment(day: int, hour: int) -> dt.datetime:
            return dt.datetime.combine(now.date() + dt.timedelta(days=day), dt.time(hour), LISBON_TZ)

        for vehicle_id, name, d1, h1, d2, h2, destination in _SAMPLE:
            status: BookingStatus = STATUS_DONE if d2 < 0 else STATUS_ACTIVE if d1 <= 0 else STATUS_BOOKED
            self._store(
                Booking(
                    id=str(uuid.uuid4()), vehicle_id=vehicle_id,
                    driver_email="exemplo@example.invalid", driver_name=name,
                    start_at=moment(d1, h1), end_at=moment(d2, h2), destination=destination, status=status,
                )
            )

    def _store(self, booking: Booking) -> Booking:
        self._bookings[booking.id] = booking
        return booking

    def _vehicle(self, vehicle_id: str) -> Vehicle:
        try:
            return self._vehicles[vehicle_id]
        except KeyError:
            raise VehicleNotFound("Viatura não encontrada.") from None

    def _booking(self, booking_id: str) -> Booking:
        try:
            return self._bookings[booking_id]
        except KeyError:
            raise VehicleNotFound("Essa reserva já não existe.") from None

    def _active(self, vehicle_id: str) -> Booking | None:
        return next(
            (b for b in self._bookings.values() if b.vehicle_id == vehicle_id and b.status == STATUS_ACTIVE), None
        )

    def _check_free(
        self, vehicle_id: str, start_at: dt.datetime, end_at: dt.datetime, *, skip: str | None = None
    ) -> None:
        vehicle = self._vehicle(vehicle_id)
        clashes = [
            b for b in self._bookings.values()
            if b.vehicle_id == vehicle_id and b.id != skip and b.status != STATUS_DONE
            and b.start_at < end_at and b.end_at > start_at
        ]
        if clashes:
            first = min(clashes, key=lambda b: b.start_at)
            start, end = first.start_at.astimezone(LISBON_TZ), first.end_at.astimezone(LISBON_TZ)
            raise VehicleConflict(
                f"{vehicle.name}: já está com {first.driver_name} de {start:%d/%m %H:%M} a {end:%d/%m %H:%M}."
            )

    def _check_not_out(self, vehicle_id: str) -> None:
        """Uma viagem que passou da hora de entrega continua a ocupar a viatura."""
        out = self._active(vehicle_id)
        if out is not None:
            raise VehicleConflict(f"{self._vehicle(vehicle_id).name}: ainda está com {out.driver_name}.")

    def list_vehicles(self) -> list[Vehicle]:
        with self._lock:
            return list(self._vehicles.values())

    def list_bookings(self, start_at: dt.datetime, end_at: dt.datetime) -> list[Booking]:
        with self._lock:
            found = [b for b in self._bookings.values() if b.start_at < end_at and b.end_at > start_at]
        return sorted(found, key=lambda b: b.start_at)

    def current_and_next(self, now: dt.datetime) -> dict[str, tuple[Booking | None, Booking | None]]:
        with self._lock:
            result: dict[str, tuple[Booking | None, Booking | None]] = {}
            for vehicle_id in self._vehicles:
                upcoming = [
                    b for b in self._bookings.values()
                    if b.vehicle_id == vehicle_id and b.status == STATUS_BOOKED and b.end_at > now
                ]
                result[vehicle_id] = (self._active(vehicle_id), min(upcoming, key=lambda b: b.start_at, default=None))
            return result

    def get_booking(self, booking_id: str) -> Booking:
        with self._lock:
            return self._booking(booking_id)

    def create_booking(
        self, driver: Driver, *, vehicle_id: str, start_at: dt.datetime, end_at: dt.datetime,
        destination: str, start_now: bool, now: dt.datetime,
    ) -> Booking:
        with self._lock:
            self._vehicle(vehicle_id)
            if start_now:
                self._check_not_out(vehicle_id)
            self._check_free(vehicle_id, start_at, end_at)
            return self._store(
                Booking(
                    id=str(uuid.uuid4()), vehicle_id=vehicle_id, driver_email=driver.email, driver_name=driver.name,
                    start_at=start_at, end_at=end_at, destination=destination,
                    status=STATUS_ACTIVE if start_now else STATUS_BOOKED,
                )
            )

    def update_booking(
        self, booking_id: str, *, vehicle_id: str, start_at: dt.datetime, end_at: dt.datetime,
        destination: str, now: dt.datetime,
    ) -> Booking:
        with self._lock:
            booking = self._booking(booking_id)
            self._check_free(vehicle_id, start_at, end_at, skip=booking_id)
            return self._store(
                replace(booking, vehicle_id=vehicle_id, start_at=start_at, end_at=end_at, destination=destination)
            )

    def release_booking(self, booking_id: str) -> None:
        with self._lock:
            self._booking(booking_id)
            del self._bookings[booking_id]

    def start_trip(self, booking_id: str, *, now: dt.datetime) -> Booking:
        with self._lock:
            booking = self._booking(booking_id)
            start_at = min(booking.start_at, now)
            self._check_not_out(booking.vehicle_id)
            self._check_free(booking.vehicle_id, start_at, booking.end_at, skip=booking_id)
            return self._store(replace(booking, start_at=start_at, status=STATUS_ACTIVE))

    def finish_trip(
        self, booking_id: str, *, location: str, range_km: int, note: str, now: dt.datetime
    ) -> Booking:
        with self._lock:
            booking = self._booking(booking_id)
            if booking.status == STATUS_DONE:
                # Correção: só faz sentido enquanto mais ninguém levou a viatura.
                later = [
                    b for b in self._bookings.values()
                    if b.vehicle_id == booking.vehicle_id and b.id != booking_id
                    and b.status != STATUS_BOOKED and b.end_at > booking.end_at
                ]
                if later:
                    raise VehicleConflict("A viatura já foi usada por outra pessoa depois desta viagem.")
            else:
                booking = self._store(replace(booking, end_at=max(now, booking.start_at), status=STATUS_DONE))
            vehicle = self._vehicle(booking.vehicle_id)
            self._vehicles[vehicle.id] = replace(vehicle, location=location, range_km=range_km)
            return booking
