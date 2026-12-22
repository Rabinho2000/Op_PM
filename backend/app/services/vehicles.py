"""Viaturas partilhadas: contrato com o sistema que guarda as reservas.

O Op_PM **não** guarda reservas de viaturas. A fonte de verdade é o bot de
Telegram já em uso; esta página é outra forma de o controlar. Guardar uma
segunda lista aqui obrigaria a sincronizar as duas (ver docs/API_VEHICLES.md).

`VehicleSource` é tudo o que uma fonte tem de saber fazer. Hoje só existe a de
exemplo da versão beta (`app/adapters/vehicles_sample.py`); a do bot entra como outro
adaptador, sem mexer nas rotas nem no frontend. As regras que têm de valer para
toda a gente (conflitos de horário) são da fonte, porque só ela vê também o que
é feito no Telegram. Aqui valida-se o que é do Op_PM: datas com sentido e cada
pessoa só mexer nas próprias reservas.
"""
from __future__ import annotations

import datetime as dt
from dataclasses import dataclass
from functools import lru_cache
from typing import Literal, Protocol

from app.config import get_settings
from app.utils.timezones import LISBON_TZ, today_lisbon

BookingStatus = Literal["reservada", "em_viagem", "terminada"]
STATUS_BOOKED: BookingStatus = "reservada"
STATUS_ACTIVE: BookingStatus = "em_viagem"
STATUS_DONE: BookingStatus = "terminada"

# Depois de terminar, a localização e a autonomia podem ser corrigidas durante este tempo.
CORRECTION_WINDOW = dt.timedelta(hours=2)
# Margem para o tempo que passa entre abrir o formulário e carregar em «Reservar».
PAST_TOLERANCE = dt.timedelta(minutes=10)


class VehicleError(Exception):
    """Pedido recusado; a mensagem é mostrada tal e qual a quem o fez."""


class VehicleNotFound(VehicleError):
    pass


class VehicleForbidden(VehicleError):
    pass


class VehicleConflict(VehicleError):
    """O estado atual da viatura ou da reserva não permite a operação."""


class VehicleSourceUnavailable(VehicleError):
    """Sem fonte configurada, ou a fonte não respondeu."""


@dataclass(frozen=True)
class Driver:
    """Quem faz o pedido. O email é a chave comum entre o Op_PM e a fonte."""

    email: str
    name: str


@dataclass(frozen=True)
class Vehicle:
    id: str
    name: str
    plate: str
    location: str
    range_km: int | None


@dataclass(frozen=True)
class Booking:
    id: str
    vehicle_id: str
    driver_email: str
    driver_name: str
    start_at: dt.datetime
    end_at: dt.datetime
    destination: str
    status: BookingStatus

    def belongs_to(self, driver: Driver) -> bool:
        return self.driver_email.strip().lower() == driver.email.strip().lower()


class VehicleSource(Protocol):
    office_location: str
    # True = dados de exemplo: a página avisa que as reservas não contam.
    sample_data: bool

    def list_vehicles(self) -> list[Vehicle]: ...

    def list_bookings(self, start_at: dt.datetime, end_at: dt.datetime) -> list[Booking]:
        """Reservas que tocam em [start_at, end_at[, em qualquer estado."""
        ...

    def current_and_next(self, now: dt.datetime) -> dict[str, tuple[Booking | None, Booking | None]]:
        """Por viatura: a viagem em curso e a reserva seguinte."""
        ...

    def get_booking(self, booking_id: str) -> Booking: ...

    def create_booking(
        self, driver: Driver, *, vehicle_id: str, start_at: dt.datetime, end_at: dt.datetime,
        destination: str, start_now: bool, now: dt.datetime,
    ) -> Booking: ...

    def update_booking(
        self, booking_id: str, *, vehicle_id: str, start_at: dt.datetime, end_at: dt.datetime,
        destination: str, now: dt.datetime,
    ) -> Booking: ...

    def release_booking(self, booking_id: str) -> None: ...

    def start_trip(self, booking_id: str, *, now: dt.datetime) -> Booking: ...

    def finish_trip(
        self, booking_id: str, *, location: str, range_km: int, note: str, now: dt.datetime
    ) -> Booking: ...


@lru_cache(maxsize=1)
def _sample_source(day: dt.date) -> VehicleSource:
    """Uma por dia: os exemplos são relativos a hoje e os testes de ontem desaparecem."""
    from app.adapters.vehicles_sample import SampleVehicleSource

    return SampleVehicleSource(now=dt.datetime.combine(day, dt.time(12), LISBON_TZ))


def get_vehicle_source() -> VehicleSource:
    """Dependência das rotas; os testes substituem-na por uma fonte própria."""
    if get_settings().vehicles_source == "beta":
        return _sample_source(today_lisbon())
    raise VehicleSourceUnavailable("A gestão de viaturas ainda não está ligada neste servidor.")


def _own(source: VehicleSource, booking_id: str, driver: Driver, action: str) -> Booking:
    booking = source.get_booking(booking_id)
    if not booking.belongs_to(driver):
        raise VehicleForbidden(f"Só quem fez a reserva a pode {action}.")
    return booking


def _check_period(start_at: dt.datetime, end_at: dt.datetime) -> None:
    if end_at <= start_at:
        raise VehicleError("A entrega tem de ser depois do levantamento.")


def create_booking(
    source: VehicleSource, driver: Driver, *, vehicle_id: str, start_at: dt.datetime | None,
    end_at: dt.datetime, destination: str, now: dt.datetime,
) -> Booking:
    """Sem `start_at`, a pessoa leva a viatura já («Usar agora»)."""
    start_now = start_at is None
    start = now if start_at is None else start_at
    _check_period(start, end_at)
    if start < now - PAST_TOLERANCE:
        raise VehicleError("Essa hora já passou.")
    return source.create_booking(
        driver, vehicle_id=vehicle_id, start_at=start, end_at=end_at,
        destination=destination, start_now=start_now, now=now,
    )


def update_booking(
    source: VehicleSource, driver: Driver, booking_id: str, *, vehicle_id: str,
    start_at: dt.datetime, end_at: dt.datetime, destination: str, now: dt.datetime,
) -> Booking:
    booking = _own(source, booking_id, driver, "alterar")
    if booking.status == STATUS_DONE:
        raise VehicleConflict("Esta viagem já terminou.")
    if booking.status == STATUS_ACTIVE and (vehicle_id != booking.vehicle_id or start_at != booking.start_at):
        raise VehicleConflict("Com a viagem em curso só dá para mudar a entrega e o destino.")
    _check_period(start_at, end_at)
    if end_at <= now or (start_at != booking.start_at and start_at < now - PAST_TOLERANCE):
        raise VehicleError("Essa hora já passou.")
    return source.update_booking(
        booking_id, vehicle_id=vehicle_id, start_at=start_at, end_at=end_at, destination=destination, now=now,
    )


def release_booking(source: VehicleSource, driver: Driver, booking_id: str) -> None:
    booking = _own(source, booking_id, driver, "libertar")
    if booking.status != STATUS_BOOKED:
        raise VehicleConflict("Só dá para libertar uma reserva que ainda não começou.")
    source.release_booking(booking_id)


def start_trip(source: VehicleSource, driver: Driver, booking_id: str, *, now: dt.datetime) -> Booking:
    booking = _own(source, booking_id, driver, "iniciar")
    if booking.status != STATUS_BOOKED:
        raise VehicleConflict("Esta viagem já foi iniciada.")
    if booking.end_at <= now:
        raise VehicleConflict("O horário desta reserva já passou. Faz uma nova.")
    if booking.start_at.astimezone(LISBON_TZ).date() > now.astimezone(LISBON_TZ).date():
        raise VehicleConflict("Esta reserva ainda não é para hoje.")
    return source.start_trip(booking_id, now=now)


def finish_trip(
    source: VehicleSource, driver: Driver, booking_id: str, *, location: str, range_km: int,
    note: str, now: dt.datetime,
) -> Booking:
    """Termina a viagem, ou corrige os dados se terminou há menos de duas horas."""
    booking = _own(source, booking_id, driver, "terminar")
    if booking.status == STATUS_BOOKED:
        raise VehicleConflict("Esta viagem ainda não foi iniciada.")
    if booking.status == STATUS_DONE and now - booking.end_at > CORRECTION_WINDOW:
        raise VehicleConflict("Já passaram mais de 2 horas. Fala com quem gere a frota.")
    return source.finish_trip(booking_id, location=location, range_km=range_km, note=note, now=now)
