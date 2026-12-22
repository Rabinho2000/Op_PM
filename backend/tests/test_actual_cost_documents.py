"""Custos reais lidos de PDFs (faturas/orçamentos): pré-visualizar e registar."""
from __future__ import annotations

from decimal import Decimal

from app.models.project import Project, ProjectHistory
from app.models.project_costs import ProjectActualCost
from tests.pdf_sintetico import make_pdf

DEMO_PROJECT = "Instalação Sintética de Demonstração"
CHEFE = {"X-Dev-User-Email": "chefe.sintetico@example.invalid"}
PM = {"X-Dev-User-Email": "pm.um.sintetico@example.invalid"}
COM = {"X-Dev-User-Email": "comercial.sintetico@example.invalid"}
SUPPLIER_NIF = "501000003"

INVOICE = make_pdf([
    "Fornecedor Sintético de Material, Lda.",
    f"Contribuinte n.º {SUPPLIER_NIF}",
    "Fatura Nº FT 2026A/77",
    "Data: 2026-11-06",
    "Cabo solar   100   2,10   210,00",
    "Taxa 23,00%   Base de Incidência 210,00   IVA 48,30",
    "Total de I.V.A.   48,30",
    "TOTAL €   258,30",
])
SCAN = make_pdf(["Original"])


def _url(db_session) -> str:
    project = db_session.query(Project).filter(Project.name == DEMO_PROJECT).one()
    return f"/api/projects/{project.id}/costs/documents"


def _preview(api_client, url, files, headers=PM):
    return api_client.post(
        f"{url}/preview", files=[("files", (name, content, "application/pdf")) for name, content in files], headers=headers
    )


def _item(preview: dict, **changes) -> dict:
    item = {
        "reference": preview["reference"],
        "file_name": preview["file_name"],
        "category": "7_elec_material",
        "net": preview["net"],
        "vat": preview["vat"],
        "total": preview["total"],
        "share_pct": "100",
        "document_date": preview["document_date"],
        "supplier": preview["supplier"] or "",
        "supplier_nif": preview["supplier_nif"] or "",
        "document_number": preview["document_number"] or "",
        "description": "",
    }
    item.update(changes)
    return item


def test_preview_register_duplicate_and_supplier_memory(api_client, db_session):
    url = _url(db_session)
    response = _preview(api_client, url, [("fatura.pdf", INVOICE), ("digitalizada.pdf", SCAN)])
    assert response.status_code == 200
    invoice, scan = response.json()
    assert invoice["status"] == "ok" and invoice["net"] == "210.00" and invoice["vat"] == "48.30"
    assert invoice["supplier_nif"] == SUPPLIER_NIF and invoice["duplicate"] is False
    assert invoice["suggested_category"] is None
    assert scan["status"] == "sem_texto"
    # Nada foi gravado na pré-visualização.
    assert db_session.query(ProjectActualCost).count() == 0

    # O PM regista metade do documento nesta obra (a outra metade é de outra obra).
    body = api_client.post(url, json={"items": [_item(invoice, share_pct="50", supplier="Fornecedor A")]}, headers=PM)
    assert body.status_code == 201, body.text
    cost = body.json()["actual_costs"][0]
    assert cost["source"] == "documento" and cost["amount"] == "105.00"
    assert (cost["gross_amount"], cost["vat_amount"], cost["share_pct"]) == ("258.30", "48.30", "50.00")
    assert cost["supplier_nif"] == SUPPLIER_NIF and cost["file_name"] == "fatura.pdf"
    assert db_session.query(ProjectHistory).filter(ProjectHistory.field_name == "cost.actual").count() == 1

    # O mesmo PDF: marcado como já registado, com o fornecedor e a categoria aprendidos.
    again = _preview(api_client, url, [("copia.pdf", INVOICE)]).json()[0]
    assert again["duplicate"] is True and again["messages"][0].startswith("Este documento já está registado")
    assert again["supplier"] == "Fornecedor A" and again["suggested_category"] == "7_elec_material"
    conflict = api_client.post(url, json={"items": [_item(again)]}, headers=PM)
    assert conflict.status_code == 409 and "copia.pdf" in conflict.json()["detail"]


def test_validation_and_permissions(api_client, db_session):
    url = _url(db_session)
    preview = _preview(api_client, url, [("fatura.pdf", INVOICE)], headers=CHEFE).json()[0]
    assert _preview(api_client, url, [("fatura.pdf", INVOICE)], headers=COM).status_code == 403
    assert api_client.post(url, json={"items": [_item(preview)]}, headers=COM).status_code == 403
    assert _preview(api_client, url, [("fatura.docx", b"x")], headers=CHEFE).status_code == 422
    # Ficheiro com extensão .pdf mas que não é PDF: erro só nesse documento.
    bad = _preview(api_client, url, [("falso.pdf", b"isto nao e um pdf")], headers=CHEFE).json()[0]
    assert bad["status"] == "erro"

    for changes in ({"category": "17_x"}, {"net": "0"}, {"share_pct": "0"}, {"share_pct": "120"}, {"reference": "abc"}):
        status = api_client.post(url, json={"items": [_item(preview, **changes)]}, headers=CHEFE).status_code
        assert status == 422, changes
    # O mesmo documento duas vezes no mesmo pedido.
    assert api_client.post(url, json={"items": [_item(preview), _item(preview)]}, headers=CHEFE).status_code == 409
    # Nota de crédito (negativo) é aceite.
    created = api_client.post(url, json={"items": [_item(preview, net="-210.00", total="-258.30")]}, headers=CHEFE)
    assert created.status_code == 201 and Decimal(created.json()["actual_cost_total"]) == Decimal("-210.00")
