"""Viaturas: regras, API e isolamento entre pessoas, sobre a fonte de exemplo."""
from __future__ import annotations

import datetime as dt

import pytest

from app.adapters.vehicles_sample import SampleVehicleSource
from app.api.routes_vehicles import get_now
from app.config import Settings
from app.main import app
from app.services.vehicles import get_vehicle_source
from app.utils.timezones import LISBON_TZ

CHEFE = {"X-Dev-User-Email": "chefe.sintetico@example.invalid"}
PM = {"X-Dev-User-Email": "pm.um.sintetico@example.invalid"}
URL = "/api/vehicles"


def at(day: int, hour: int, minute: int = 0) -> dt.datetime:
    return dt.datetime(2026, 12, day, hour, minute, tzinfo=LISBON_TZ)


class Clock:
    def __init__(self) -> None:
        self.now = at(22, 11, 30)


@pytest.fixture
def clock():
    clock = Clock()
    source = SampleVehicleSource(now=clock.now, sample=False)
    app.dependency_overrides[get_vehicle_source] = lambda: source
    app.dependency_overrides[get_now] = lambda: clock.now
    yield clock
    app.dependency_overrides.pop(get_vehicle_source, None)
    app.dependency_overrides.pop(get_now, None)


def book(client, start, end, *, vehicle="duster", headers=CHEFE, destination="Évora"):
    return client.post(
        f"{URL}/bookings", headers=headers,
        json={
            "vehicle_id": vehicle, "start_at": start.isoformat() if start else None,
            "end_at": end.isoformat(), "destination": destination,
        },
    )


def finish(client, booking_id, *, headers=CHEFE, **body):
    payload = {"location": "Garagem do escritório", "range_km": 230, **body}
    return client.post(f"{URL}/bookings/{booking_id}/finish", headers=headers, json=payload)


def vehicle(client, vehicle_id="duster", headers=CHEFE):
    body = client.get(URL, headers=headers).json()
    return next(v for v in body["vehicles"] if v["id"] == vehicle_id)


def test_book_start_and_finish_updates_the_vehicle(api_client, clock):
    created = book(api_client, at(22, 14), at(22, 18))
    assert created.status_code == 201, created.text
    booking = created.json()
    assert booking["is_mine"] is True and booking["status"] == "reservada"
    assert "driver_email" not in booking
    assert vehicle(api_client)["next"]["id"] == booking["id"]

    started = api_client.post(f"{URL}/bookings/{booking['id']}/start", headers=CHEFE)
    assert started.status_code == 200, started.text
    # Levantada antes da hora: a viagem passa a contar desde agora.
    assert dt.datetime.fromisoformat(started.json()["start_at"]) == clock.now
    assert vehicle(api_client)["current"]["id"] == booking["id"]
    assert vehicle(api_client, headers=PM)["current"]["is_mine"] is False

    clock.now = at(22, 16)
    done = finish(api_client, booking["id"], location="  Rua X, 20 ", range_km=180)
    assert done.status_code == 200, done.text
    assert dt.datetime.fromisoformat(done.json()["end_at"]) == clock.now
    state = vehicle(api_client)
    assert (state["location"], state["range_km"], state["current"]) == ("Rua X, 20", 180, None)


def test_use_now_and_conflicts(api_client, clock):
    assert book(api_client, at(22, 14), at(22, 17), headers=PM).status_code == 201
    clash = book(api_client, None, at(22, 18))
    assert clash.status_code == 409
    assert "14:00" in clash.json()["detail"]

    # Encostadas não chocam.
    now = book(api_client, None, at(22, 14))
    assert now.status_code == 201 and now.json()["status"] == "em_viagem"
    assert book(api_client, None, at(22, 18), vehicle="tesla").status_code == 201


def test_late_return_still_blocks_the_vehicle(api_client, clock):
    late = book(api_client, None, at(22, 13)).json()
    mine = book(api_client, at(22, 14), at(22, 18), headers=PM).json()
    clock.now = at(22, 14, 5)
    blocked = api_client.post(f"{URL}/bookings/{mine['id']}/start", headers=PM)
    assert blocked.status_code == 409 and "ainda está com" in blocked.json()["detail"]
    assert finish(api_client, late["id"]).status_code == 200
    assert api_client.post(f"{URL}/bookings/{mine['id']}/start", headers=PM).status_code == 200


def test_only_the_driver_changes_a_booking(api_client, clock):
    booking = book(api_client, at(22, 14), at(22, 18)).json()
    url = f"{URL}/bookings/{booking['id']}"
    body = {k: booking[k] for k in ("vehicle_id", "start_at", "end_at", "destination")}
    assert api_client.patch(url, headers=PM, json=body).status_code == 403
    assert api_client.delete(url, headers=PM).status_code == 403
    assert api_client.post(f"{url}/start", headers=PM).status_code == 403
    assert finish(api_client, booking["id"], headers=PM).status_code == 403

    changed = api_client.patch(url, headers=CHEFE, json={**body, "vehicle_id": "corsa", "destination": "Beja"})
    assert changed.status_code == 200, changed.text
    assert (changed.json()["vehicle_id"], changed.json()["destination"]) == ("corsa", "Beja")
    assert api_client.delete(url, headers=CHEFE).status_code == 204
    assert api_client.delete(url, headers=CHEFE).status_code == 404


def test_running_trip_can_only_be_extended(api_client, clock):
    trip = book(api_client, None, at(22, 14)).json()
    book(api_client, at(22, 17), at(22, 19), headers=PM)
    url = f"{URL}/bookings/{trip['id']}"
    body = {k: trip[k] for k in ("vehicle_id", "start_at", "end_at", "destination")}
    assert api_client.patch(url, headers=CHEFE, json={**body, "end_at": at(22, 16).isoformat()}).status_code == 200
    assert api_client.patch(url, headers=CHEFE, json={**body, "end_at": at(22, 18).isoformat()}).status_code == 409
    assert api_client.patch(url, headers=CHEFE, json={**body, "vehicle_id": "corsa"}).status_code == 409
    assert api_client.delete(url, headers=CHEFE).status_code == 409


def test_finish_can_be_corrected_for_two_hours(api_client, clock):
    trip = book(api_client, None, at(22, 18)).json()
    assert finish(api_client, trip["id"]).status_code == 200
    clock.now = at(22, 13)
    fixed = finish(api_client, trip["id"], range_km=320)
    assert fixed.status_code == 200
    assert dt.datetime.fromisoformat(fixed.json()["end_at"]) == at(22, 11, 30)
    assert vehicle(api_client)["range_km"] == 320
    clock.now = at(22, 13, 31)
    assert finish(api_client, trip["id"]).status_code == 409


def test_correction_does_not_overwrite_the_next_driver(api_client, clock):
    first = book(api_client, None, at(22, 13)).json()
    finish(api_client, first["id"])
    clock.now = at(22, 11, 45)
    second = book(api_client, None, at(22, 13), headers=PM).json()
    assert finish(api_client, first["id"], range_km=1).status_code == 409
    clock.now = at(22, 12)
    finish(api_client, second["id"], headers=PM, range_km=99)
    assert finish(api_client, first["id"], range_km=1).status_code == 409
    assert vehicle(api_client)["range_km"] == 99


@pytest.mark.parametrize(
    ("start", "end", "destination", "status"),
    [
        (at(23, 18), at(23, 9), "Évora", 422),
        (at(22, 9), at(22, 18), "Évora", 422),
        (at(23, 9), at(23, 18), "   ", 422),
    ],
)
def test_invalid_bookings_are_refused(api_client, clock, start, end, destination, status):
    assert book(api_client, start, end, destination=destination).status_code == status


def test_naive_datetimes_unknown_vehicles_and_future_starts_are_refused(api_client, clock):
    body = {"vehicle_id": "duster", "start_at": "2026-12-23T09:00", "end_at": "2026-12-23T18:00", "destination": "X"}
    assert api_client.post(f"{URL}/bookings", headers=CHEFE, json=body).status_code == 422
    assert book(api_client, at(23, 9), at(23, 18), vehicle="nao-existe").status_code == 404
    tomorrow = book(api_client, at(23, 9), at(23, 18)).json()
    assert api_client.post(f"{URL}/bookings/{tomorrow['id']}/start", headers=CHEFE).status_code == 409
    assert finish(api_client, tomorrow["id"]).status_code == 409


def test_listing_uses_lisbon_days(api_client, clock):
    late = book(api_client, at(23, 23), at(24, 1)).json()

    def ids(start: str, end: str) -> list[str]:
        response = api_client.get(f"{URL}/bookings?from={start}&to={end}", headers=PM)
        assert response.status_code == 200, response.text
        return [b["id"] for b in response.json()]

    assert ids("2026-12-23", "2026-12-23") == ids("2026-12-24", "2026-12-24") == [late["id"]]
    assert ids("2026-12-25", "2026-12-25") == []
    for bad in ("from=2026-12-24&to=2026-12-23", "from=2026-01-01&to=2026-12-31"):
        assert api_client.get(f"{URL}/bookings?{bad}", headers=PM).status_code == 422


def test_unavailable_by_default_and_permission_comes_first(api_client):
    response = api_client.get(URL, headers=CHEFE)
    assert response.status_code == 503
    assert "ainda não está ligada" in response.json()["detail"]
    assert api_client.get(URL).status_code == 401


def test_external_installers_have_no_access():
    from app.security.catalog import ROLE_INSTALLER_COLLABORATOR, ROLE_PERMISSIONS

    with_access = {role for role, codes in ROLE_PERMISSIONS.items() if "vehicle.use" in codes}
    assert with_access == set(ROLE_PERMISSIONS) - {ROLE_INSTALLER_COLLABORATOR}


def test_sample_data_is_consistent():
    source = SampleVehicleSource(now=at(22, 11, 30))
    bookings = source.list_bookings(at(1, 0), at(31, 0))
    assert bookings
    for a in bookings:
        assert a.start_at < a.end_at
        assert not any(b.id != a.id and b.vehicle_id == a.vehicle_id and b.start_at < a.end_at and b.end_at > a.start_at
                       for b in bookings)


def test_beta_source_is_labelled_and_renewed_every_day(api_client, monkeypatch):
    monkeypatch.setattr("app.services.vehicles.get_settings", lambda: Settings(APP_ENV="test", VEHICLES_SOURCE="beta"))
    today = [dt.date(2026, 12, 22)]
    monkeypatch.setattr("app.services.vehicles.today_lisbon", lambda: today[0])
    first = get_vehicle_source()
    assert get_vehicle_source() is first
    assert api_client.get(URL, headers=CHEFE).json()["sample_data"] is True
    today[0] = dt.date(2026, 12, 23)
    assert get_vehicle_source() is not first
