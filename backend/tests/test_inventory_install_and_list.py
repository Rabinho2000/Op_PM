"""Separador Inventário do projeto (fase 1): "Marcar como instalado" num só
passo, lista de material do projeto sem duplicados e tirar linhas da lista.
"""
from __future__ import annotations

from app.models.inventory import InventoryItem, InventoryMovement
from app.models.project import Project

PM = {"X-Dev-User-Email": "pm.um.sintetico@example.invalid"}
COMERCIAL = {"X-Dev-User-Email": "comercial.sintetico@example.invalid"}


def _project(db):
    return db.query(Project).filter(Project.name == "Instalação Sintética de Demonstração").one()


def _item(db, api_client, sku: str, stock: str | None = None, category: str | None = "Inversores") -> InventoryItem:
    item = InventoryItem(sku=sku, name=f"Artigo {sku}", unit="un", category=category)
    db.add(item)
    db.commit()
    db.refresh(item)
    if stock:
        resp = api_client.post(
            "/api/inventory/movements",
            json={"item_id": str(item.id), "movement_type": "entrada", "quantity": stock},
            headers=PM,
        )
        assert resp.status_code == 201, resp.text
    return item


def _summary(api_client, project) -> dict:
    resp = api_client.get(f"/api/projects/{project.id}/inventory", headers=PM)
    assert resp.status_code == 200, resp.text
    return resp.json()


def test_install_reserves_what_is_missing_and_consumes_in_one_step(db_session, api_client):
    project = _project(db_session)
    item = _item(db_session, api_client, "INST-1", stock="10")
    base = f"/api/projects/{project.id}/inventory"
    assert api_client.post(f"{base}/reserve", json={"item_id": str(item.id), "quantity": "2"}, headers=PM).status_code == 201

    resp = api_client.post(
        f"{base}/install", json={"item_id": str(item.id), "quantity": "5", "idempotency_key": "inst-1"}, headers=PM
    )
    assert resp.status_code == 201, resp.text
    assert resp.json()["movement_type"] == "consumo"
    types = [m.movement_type for m in db_session.query(InventoryMovement).filter_by(item_id=item.id, project_id=project.id)]
    assert sorted(types) == ["consumo", "reserva", "reserva"]

    # Repetir o mesmo pedido não cria movimentos novos.
    again = api_client.post(
        f"{base}/install", json={"item_id": str(item.id), "quantity": "5", "idempotency_key": "inst-1"}, headers=PM
    )
    assert again.status_code == 201
    assert again.json()["id"] == resp.json()["id"]
    assert db_session.query(InventoryMovement).filter_by(item_id=item.id, project_id=project.id).count() == 3


def test_install_without_enough_stock_writes_nothing(db_session, api_client):
    project = _project(db_session)
    item = _item(db_session, api_client, "INST-2", stock="3")
    resp = api_client.post(
        f"/api/projects/{project.id}/inventory/install", json={"item_id": str(item.id), "quantity": "5"}, headers=PM
    )
    assert resp.status_code == 400
    assert "Peça o material em falta" in resp.json()["detail"]
    assert db_session.query(InventoryMovement).filter_by(item_id=item.id, project_id=project.id).count() == 0


def test_material_list_add_duplicate_and_remove(db_session, api_client):
    project = _project(db_session)
    item = _item(db_session, api_client, "LIST-1", stock="10")
    base = f"/api/projects/{project.id}/inventory/requirements"
    created = api_client.post(base, json={"item_id": str(item.id), "quantity_required": "4"}, headers=PM)
    assert created.status_code == 201, created.text

    duplicate = api_client.post(base, json={"item_id": str(item.id), "quantity_required": "1"}, headers=PM)
    assert duplicate.status_code == 400
    assert "já está na lista" in duplicate.json()["detail"]

    rid = created.json()["id"]
    assert api_client.delete(f"{base}/{rid}", headers=COMERCIAL).status_code in (403, 404)
    assert api_client.delete(f"{base}/{rid}", headers=PM).status_code == 204
    assert all(r["id"] != rid for r in _summary(api_client, project)["requirements"])


def test_cannot_remove_a_line_with_reserved_material(db_session, api_client):
    project = _project(db_session)
    item = _item(db_session, api_client, "LIST-2", stock="10")
    base = f"/api/projects/{project.id}/inventory"
    rid = api_client.post(
        f"{base}/requirements", json={"item_id": str(item.id), "quantity_required": "4"}, headers=PM
    ).json()["id"]
    api_client.post(f"{base}/reserve", json={"item_id": str(item.id), "quantity": "1"}, headers=PM)
    resp = api_client.delete(f"{base}/requirements/{rid}", headers=PM)
    assert resp.status_code == 400
    assert "Cancele a reserva" in resp.json()["detail"]


def test_material_groups_are_listed_in_order_and_loose_pieces_are_refused(db_session, api_client):
    project = _project(db_session)
    groups = _summary(api_client, project)["material_groups"]
    assert [g["label"] for g in groups] == [
        "Painéis",
        "Estrutura",
        "Lastro",
        "Cabo DC",
        "Inversores",
        "Baterias",
        "Quadro de backup (Gateway)",
        "Carregadores VE",
        "Quadro FV",
        "Contador de produção",
        "Placas de linha de vida",
    ]
    assert next(g for g in groups if g["key"] == "lastro")["parent"] == "estrutura"

    breaker = _item(db_session, api_client, "DISJ-SOLTO", category="Proteções/Quadros")
    resp = api_client.post(
        f"/api/projects/{project.id}/inventory/requirements",
        json={"item_id": str(breaker.id), "quantity_required": "2"},
        headers=PM,
    )
    assert resp.status_code == 400
    assert "Quadro FV" in resp.json()["detail"]


def test_not_applicable_group(db_session, api_client):
    project = _project(db_session)
    base = f"/api/projects/{project.id}/inventory"
    resp = api_client.put(f"{base}/groups/baterias", json={"not_applicable": True}, headers=PM)
    assert resp.status_code == 200, resp.text
    assert next(g for g in resp.json() if g["key"] == "baterias")["not_applicable"] is True
    assert next(g for g in _summary(api_client, project)["material_groups"] if g["key"] == "baterias")["not_applicable"]
    assert api_client.put(f"{base}/groups/baterias", json={"not_applicable": True}, headers=COMERCIAL).status_code in (403, 404)
    assert api_client.put(f"{base}/groups/inexistente", json={"not_applicable": True}, headers=PM).status_code == 404

    # Adicionar um artigo do grupo desfaz o "não se aplica".
    battery = _item(db_session, api_client, "BAT-1", category="Baterias")
    created = api_client.post(
        f"{base}/requirements", json={"item_id": str(battery.id), "quantity_required": "1"}, headers=PM
    )
    assert created.status_code == 201
    assert created.json()["group_key"] == "baterias"
    assert not next(g for g in _summary(api_client, project)["material_groups"] if g["key"] == "baterias")["not_applicable"]

    # Com artigos na lista, não pode ser marcado como não se aplica.
    blocked = api_client.put(f"{base}/groups/baterias", json={"not_applicable": True}, headers=PM)
    assert blocked.status_code == 400
