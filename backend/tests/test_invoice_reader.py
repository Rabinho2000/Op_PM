"""Leitura de faturas/orçamentos de fornecedores (PDF sintéticos)."""
from __future__ import annotations

from datetime import date
from decimal import Decimal

import pytest

from app.services.invoice_reader import InvoiceReadError, parse_number, read_invoice, valid_pt_nif
from tests.pdf_sintetico import make_pdf

OWN = {"515346306"}
SUPPLIER_NIF = "501000003"  # NIF sintético válido


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("1.234,56 €", "1234.56"),
        ("1 234,56", "1234.56"),
        ("€ 20,410.86", "20410.86"),
        ("258,30", "258.30"),
        ("6.339,66 €", "6339.66"),
    ],
)
def test_parse_number(raw, expected):
    assert parse_number(raw) == Decimal(expected)


def test_valid_pt_nif():
    assert valid_pt_nif(SUPPLIER_NIF) and valid_pt_nif("515346306")
    assert not valid_pt_nif("501000004") and not valid_pt_nif("12345")


def test_invoice_with_vat_triple_and_discount_reads_base_vat_total():
    pdf = make_pdf([
        "Fornecedor Sintético de Material, Lda.",
        f"Contribuinte n.º {SUPPLIER_NIF}",
        "Fatura Nº FT 2026A/77",
        "Data: 2026-11-06      Vencimento: 2026-12-21",
        "V/ Nº Contribuinte: 515346306",
        "Proposta Cliente no. 12 de 05.11.2026",
        "Artigo   Qtd   Pr. Unit.   Valor",
        "Cabo solar 6 mm2   100   2,10   210,00",
        "Total Ilíquido   250,00",
        "Desconto Comercial   40,00",
        "Taxa 23,00%   Base de Incidência 210,00   IVA 48,30",
        "Total de I.V.A.   48,30",
        "TOTAL €   258,30",
    ])
    result = read_invoice(pdf, own_nifs=OWN)
    assert result.status == "ok"
    assert (result.net, result.vat, result.total) == (Decimal("210.00"), Decimal("48.30"), Decimal("258.30"))
    assert result.document_date == date(2026, 11, 6)  # emissão, não a proposta nem o vencimento
    assert result.document_number == "FT 2026A/77"
    assert result.kind == "Fatura"
    assert result.supplier_nif == SUPPLIER_NIF  # nunca o nosso NIF
    assert result.supplier_name == "Fornecedor Sintético de Material, Lda."


def test_quote_without_vat_uses_total_as_net():
    pdf = make_pdf([
        "Estruturas Sintéticas, S.A.",
        "Orçamento n.º ORC-2026/15",
        "Data: 03/11/2026",
        "Perfil de alumínio   20   18,04 €   360,80 €",
        "Grampos   100   7,67 €   766,88 €",
        "TOTAL   1 127,68 €",
        "Ao valor total deste orçamento acresce IVA à taxa legal em vigor.",
    ])
    result = read_invoice(pdf, own_nifs=OWN)
    assert result.status == "ok"
    assert result.vat_excluded and result.vat == Decimal("0.00")
    assert result.net == result.total == Decimal("1127.68")
    assert result.document_date == date(2026, 11, 3)
    assert result.kind == "Orçamento"


def test_unlabelled_total_with_vat_added_is_the_largest_amount():
    pdf = make_pdf([
        "Proposta Nº: OR 12345",
        "Date: 28.10.2026",
        "Estrutura metálica   332,800 Wp   0.0599 €/Wp   19,926.08€",
        "Suportes   484.78€",
        "€ 20,410.86",
        "O custo total da proposta é o seguinte (preços sem IVA):",
    ])
    result = read_invoice(pdf, own_nifs=OWN)
    assert result.status == "ok" and result.vat_excluded
    assert result.net == Decimal("20410.86")


def test_largest_amount_without_any_hint_needs_checking():
    pdf = make_pdf([
        "Orçamento 77",
        "Data: 01/10/2026",
        "Serviço de montagem   1   850,00   850,00",
        "Deslocação   1   120,00   120,00",
        "Validade: 30 dias. Condições de pagamento: 30 dias após a data da fatura.",
    ])
    result = read_invoice(pdf, own_nifs=OWN)
    assert result.status == "verificar"
    assert result.net == Decimal("850.00")


def test_spanish_invoice_with_anglo_thousands_and_zero_vat():
    """Regressão: «7,069.21» lido como 7,07 € (3 casas decimais à vírgula)."""
    pdf = make_pdf([
        "Distribuidora Sintética Solar S.L.U.",
        "Factura 2106-407954   20/10/2026",
        "Pos.   Código   Descripción   Cantidad   Ud.   Precio ud.   Precio total",
        "1   1358962   Inversor híbrido   2   Ud.   3,148.11   6,296.22",
        "Subtotal   EUR   6,919.14",
        "Subtotal   7,069.21",
        "más IVA   0.00   % de   7,069.21   0.00",
        "Importe final   EUR   7,069.21",
    ])
    result = read_invoice(pdf, own_nifs=OWN)
    assert result.status == "ok"
    assert result.total == result.net == Decimal("7069.21") and result.vat == Decimal("0.00")
    assert result.document_number == "2106-407954" and result.kind == "Fatura"
    assert result.document_date == date(2026, 10, 20)


def test_total_with_three_decimals():
    pdf = make_pdf([
        "Nº Orçamento: PO2026-537",
        "Data   04.11.2026",
        "Estacas   256   un   80,375   20 304,810",
        "Total Orçamento   46 248,880",
        "1. Valores acrescidos de IVA à taxa legal em vigor.",
    ])
    result = read_invoice(pdf, own_nifs=OWN)
    assert result.status == "ok" and result.net == Decimal("46248.88")


def test_vat_not_shown_counts_as_without_vat():
    pdf = make_pdf([
        "Fornecedor Intracomunitário Sintético, S.L.",
        "Pedido VP26-1",
        "DATE 22/09/2026",
        "BASE   % DISC   NET   % VAT   VAT AMOUNT   TOTAL",
        "3.377,12 €   0   3.377,12 €   3.377,12 €",
    ])
    result = read_invoice(pdf, own_nifs=OWN)
    assert result.status == "ok" and result.net == Decimal("3377.12") and result.vat == Decimal("0.00")
    assert "não indica IVA" in result.notes[0]


def test_dates_are_not_money_and_no_total_is_reported():
    pdf = make_pdf([
        "Proposta N.º PR.2026.1",
        "Date: 29.10.2026",
        "Preço excluído de Impostos e Taxas. Validade da proposta: 20 dias.",
        "Âmbito: design, fabrico e fornecimento de estrutura metálica.",
        "Prazo de entrega a combinar com o cliente após adjudicação da obra.",
    ])
    result = read_invoice(pdf, own_nifs=OWN)
    assert result.status == "sem_total"
    assert result.total is None


def test_scanned_pdf_has_no_text():
    assert read_invoice(make_pdf(["Original"]), own_nifs=OWN).status == "sem_texto"


def test_not_a_pdf_is_an_error():
    with pytest.raises(InvoiceReadError):
        read_invoice(b"PK\x03\x04 nao e pdf", own_nifs=OWN)
