"""Importação do Excel do Financial (custos por categoria e preço de venda).

Os ficheiros são gerados aqui, com a estrutura do Excel real
("Financial_Automatic_as sold.xlsm") e valores inventados."""
from __future__ import annotations

import io
import zipfile
from decimal import Decimal

import openpyxl
import pytest

from app.models.project import Project, ProjectHistory
from app.models.project_costs import COST_CATEGORIES, ProjectCostEstimate
from app.services.financial_excel import FinancialExcelError, parse_financial_excel

DEMO_PROJECT = "Instalação Sintética de Demonstração"
CHEFE = {"X-Dev-User-Email": "chefe.sintetico@example.invalid"}
PM = {"X-Dev-User-Email": "pm.um.sintetico@example.invalid"}

COSTS = {code: Decimal(100 * (i + 1)) for i, code in enumerate(COST_CATEGORIES)}
COSTS["4_labor"] = Decimal("12000.255")  # arredonda para 12000.26
TOTAL = sum(COSTS.values()) - Decimal("12000.255") + Decimal("12000.26")


def make_excel(
    *,
    costs: dict[str, object] | None = None,
    total: object = TOTAL,
    preco_cliente: object = 80000,
    investimento: object = 80000,
    costs_sheet: str = "CONCILIAÇÃO CUSTOS",
    offset_rows: int = 0,
) -> bytes:
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "INPUTS_PROPOSTA"
    ws["B5"], ws["C5"] = "Cliente", "Cliente Sintético"
    if investimento is not None:
        ws["B31"], ws["C31"], ws["D31"] = "Investimento", investimento, "€"
    ws = wb.create_sheet(costs_sheet)
    ws["A2"], ws["B2"] = "Categoria TOC Online SOLCOR", "Custo associado"
    row = 3 + offset_rows
    for code, value in (COSTS if costs is None else costs).items():
        ws.cell(row=row, column=1, value=code)
        ws.cell(row=row, column=2, value=value)
        row += 1
    ws.cell(row=row + 1, column=1, value="TOTAL")
    ws.cell(row=row + 1, column=2, value=total)
    ws = wb.create_sheet("PV_project")
    if preco_cliente is not None:
        ws["R19"], ws["S19"] = "Preço cliente", preco_cliente
    buffer = io.BytesIO()
    wb.save(buffer)
    return buffer.getvalue()


def test_parses_categories_sale_price_and_client():
    data = parse_financial_excel(make_excel())
    assert list(data.categories) == list(COST_CATEGORIES)
    assert data.categories["4_labor"] == Decimal("12000.26")
    assert data.expected_cost_total == TOTAL == data.file_total
    assert data.sale_price == Decimal("80000.00")
    assert data.client_name == "Cliente Sintético"
    assert data.warnings == []


def test_finds_rows_by_label_not_position():
    data = parse_financial_excel(make_excel(offset_rows=7, costs_sheet="Conciliacao custos"))
    assert data.categories["1_solar_panels"] == Decimal("100.00")


def test_warnings_for_missing_categories_total_and_price_mismatch():
    partial = {"1_solar_panels": 1000, "2_inverters": 500}
    data = parse_financial_excel(make_excel(costs=partial, total=9999, preco_cliente=81000, investimento=80000))
    assert set(data.categories) == {"1_solar_panels", "2_inverters"}
    assert data.sale_price == Decimal("81000.00")
    text = " ".join(data.warnings)
    assert "3_structure" in text and "TOTAL" in text and "Preço cliente" in text


def test_falls_back_to_investimento_and_warns_without_price():
    assert parse_financial_excel(make_excel(preco_cliente=None)).sale_price == Decimal("80000.00")
    data = parse_financial_excel(make_excel(preco_cliente=None, investimento=None))
    assert data.sale_price is None and any("Preço de venda" in w for w in data.warnings)


@pytest.mark.parametrize(
    ("content", "message"),
    [
        (b"isto nao e um excel", "não é um Excel"),
        (make_excel(costs_sheet="Outra folha"), "CONCILIAÇÃO CUSTOS"),
        (make_excel(costs={"1_solar_panels": None, "2_inverters": None}), "valores calculados"),
        (make_excel(costs={"1_solar_panels": -5}), "negativo"),
    ],
)
def test_rejects_invalid_files(content, message):
    with pytest.raises(FinancialExcelError, match=message):
        parse_financial_excel(content)


def test_rejects_zip_bombs():
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("xl/workbook.xml", "<workbook/>")
        archive.writestr("xl/worksheets/sheet1.xml", b"0" * (20 * 1024 * 1024))
    with pytest.raises(FinancialExcelError, match="compressão"):
        parse_financial_excel(buffer.getvalue())


def _url(db_session) -> str:
    project = db_session.query(Project).filter(Project.name == DEMO_PROJECT).one()
    return f"/api/projects/{project.id}/costs"


def _upload(content: bytes, name: str = "Financial_Automatic_as sold.xlsm"):
    return {"file": (name, content, "application/vnd.ms-excel.sheet.macroEnabled.12")}


def test_preview_does_not_save_and_import_saves(api_client, db_session):
    url = _url(db_session)
    api_client.put(url, json={"categories": {"16_other": "50", "1_solar_panels": "1"}}, headers=CHEFE)

    preview = api_client.post(f"{url}/financial-excel/preview", files=_upload(make_excel(costs={"1_solar_panels": 1000})), headers=CHEFE)
    assert preview.status_code == 200, preview.text
    body = preview.json()
    assert body["client_name"] == "Cliente Sintético" and body["file_name"] == "Financial_Automatic_as sold.xlsm"
    first = body["categories"][0]
    assert first["code"] == "1_solar_panels" and Decimal(first["amount"]) == 1000 and Decimal(first["current"]) == 1
    assert Decimal(body["sale_price"]) == 80000 and body["current_sale_price"] is None
    assert db_session.query(ProjectCostEstimate).filter_by(category="1_solar_panels").one().amount == Decimal("1.00")

    res = api_client.post(f"{url}/financial-excel", files=_upload(make_excel(costs={"1_solar_panels": 1000})), headers=CHEFE)
    assert res.status_code == 200, res.text
    costs = {c["code"]: c for c in res.json()["categories"]}
    assert Decimal(costs["1_solar_panels"]["amount"]) == 1000 and costs["1_solar_panels"]["source"] == "financial"
    # Categoria que não está no ficheiro fica como estava.
    assert Decimal(costs["16_other"]["amount"]) == 50 and costs["16_other"]["source"] == "manual"
    assert res.json()["sale_price_source"] == "financial"
    notes = {h.note for h in db_session.query(ProjectHistory).filter(ProjectHistory.source == "financial_excel")}
    assert notes == {"Excel do Financial: Financial_Automatic_as sold.xlsm"}


def test_import_permissions_and_file_checks(api_client, db_session):
    url = _url(db_session)
    assert api_client.post(f"{url}/financial-excel", files=_upload(make_excel()), headers=PM).status_code == 403
    assert api_client.post(f"{url}/financial-excel/preview", files=_upload(make_excel()), headers=PM).status_code == 403
    wrong = api_client.post(f"{url}/financial-excel", files=_upload(make_excel(), "custos.pdf"), headers=CHEFE)
    assert wrong.status_code == 422 and ".xlsm" in wrong.json()["detail"]
    broken = api_client.post(f"{url}/financial-excel", files=_upload(b"nada"), headers=CHEFE)
    assert broken.status_code == 422 and "não é um Excel" in broken.json()["detail"]
