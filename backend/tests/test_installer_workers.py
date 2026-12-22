"""Trabalhadores das empresas instaladoras: dados pessoais, cargo e formações."""
from __future__ import annotations

import pytest

from app.models.installer import Installer, InstallerTeam

CHEFE = "chefe.sintetico@example.invalid"
PM_UM = "pm.um.sintetico@example.invalid"


def _h(email: str) -> dict[str, str]:
    return {"X-Dev-User-Email": email}


@pytest.fixture
def installer(db_session) -> Installer:
    installer = Installer(name="Instaladora Sintética Trabalhadores", name_key="instaladora sintetica trabalhadores")
    db_session.add(installer)
    db_session.flush()
    db_session.add(InstallerTeam(installer_id=installer.id, name="Equipa T", name_key="equipa t"))
    db_session.flush()
    return installer


WORKER = {
    "full_name": " Trabalhador Sintético ",
    "job_title": "Eletricista",
    "phone": "910000000",
    "email": "trabalhador@example.invalid",
    "citizen_card_number": "00000000 0 ZZ0",
    "citizen_card_expiry": "2030-01-31",
    "nif": "123 456 789",
    "birth_date": "1985-04-02",
    "social_security_number": "12345678901",
    "notes": "",
}


def test_create_update_and_delete_worker_with_trainings(api_client, db_session, installer):
    base = f"/api/installers/{installer.id}/workers"
    team = installer.teams[0]
    created = api_client.post(base, json={**WORKER, "team_id": str(team.id)}, headers=_h(CHEFE))
    assert created.status_code == 201, created.text
    worker = created.json()
    assert (worker["full_name"], worker["nif"], worker["team_id"]) == ("Trabalhador Sintético", "123456789", str(team.id))

    training = api_client.post(
        f"{base}/{worker['id']}/trainings",
        json={"name": "Trabalhos em altura", "provider": "Centro sintético", "completed_on": "2026-01-10", "expires_on": "2029-01-10"},
        headers=_h(CHEFE),
    )
    assert training.status_code == 201, training.text
    assert [t["name"] for t in training.json()["trainings"]] == ["Trabalhos em altura"]

    updated = api_client.put(f"{base}/{worker['id']}", json={**WORKER, "job_title": "Chefe de equipa"}, headers=_h(CHEFE))
    assert updated.status_code == 200
    assert updated.json()["job_title"] == "Chefe de equipa"
    assert len(updated.json()["trainings"]) == 1

    listed = api_client.get(base, headers=_h(CHEFE)).json()
    assert [w["id"] for w in listed] == [worker["id"]]

    assert api_client.delete(f"{base}/{worker['id']}", headers=_h(CHEFE)).status_code == 204
    assert api_client.get(base, headers=_h(CHEFE)).json() == []


def test_only_installer_managers_see_personal_data(api_client, installer):
    base = f"/api/installers/{installer.id}/workers"
    assert api_client.get(base, headers=_h(PM_UM)).status_code == 403
    assert api_client.post(base, json=WORKER, headers=_h(PM_UM)).status_code == 403


@pytest.mark.parametrize(
    "patch",
    [{"nif": "12345"}, {"social_security_number": "123"}, {"email": "sem-arroba"}, {"full_name": ""}],
)
def test_invalid_identification_is_rejected(api_client, installer, patch):
    response = api_client.post(f"/api/installers/{installer.id}/workers", json={**WORKER, **patch}, headers=_h(CHEFE))
    assert response.status_code == 422


def test_team_must_belong_to_installer_and_training_dates_are_ordered(api_client, db_session, installer):
    other = Installer(name="Outra Sintética", name_key="outra sintetica")
    db_session.add(other)
    db_session.flush()
    other_team = InstallerTeam(installer_id=other.id, name="Equipa X", name_key="equipa x")
    db_session.add(other_team)
    db_session.flush()
    base = f"/api/installers/{installer.id}/workers"
    assert api_client.post(base, json={**WORKER, "team_id": str(other_team.id)}, headers=_h(CHEFE)).status_code == 422

    worker = api_client.post(base, json=WORKER, headers=_h(CHEFE)).json()
    bad = api_client.post(
        f"{base}/{worker['id']}/trainings",
        json={"name": "Formação", "completed_on": "2026-05-01", "expires_on": "2026-01-01"},
        headers=_h(CHEFE),
    )
    assert bad.status_code == 422
    # Um trabalhador de outro instalador não é alcançável por este caminho.
    assert api_client.get(f"/api/installers/{other.id}/workers", headers=_h(CHEFE)).json() == []
    assert api_client.put(f"/api/installers/{other.id}/workers/{worker['id']}", json=WORKER, headers=_h(CHEFE)).status_code == 404
