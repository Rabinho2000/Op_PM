"""Leitura do contrato de empreitada: preço e % por marco (contratos sintéticos)."""
from __future__ import annotations

from decimal import Decimal

from app.services.contract_reader import read_contract
from tests.pdf_sintetico import make_pdf
from tests.test_billing import ADMIN, CHEFE, FIN, PM, _create

HEAD = [
    "CONDIÇÕES PARTICULARES | UPAC",
    "PESSOA COLETIVA: CLIENTE SINTÉTICO, LDA.",
    "CONDIÇÕES ECONÓMICAS",
    "PREÇO: 123 400 € (cento e vinte e três mil e quatrocentos euros)",
    "CONDIÇÕES DE PAGAMENTO: As descritas na Cláusula 5. Condições e Forma de Pagamento, das Condições Gerais",
    "3. REGIME E PREÇO",
    "1. O Preço do Contrato é global, fixo e não revisível, sujeito ao IVA em vigor quando devido.",
    "5. CONDIÇÕES E FORMA DE PAGAMENTO",
    "1. O Preço é pago de acordo com as parcelas e nos prazos seguintes:",
]
TAIL = [
    "e) Em caso de atraso de pagamento por parte do Cliente, a Solcor não responde por atrasos.",
    "6. GARANTIA DE BOA EXECUÇÃO DOS TRABALHOS",
    "a) 100% dos trabalhos executados de acordo com o projeto.",
]
STANDARD = [
    "a) 20% a título de adiantamento, no prazo de 5 (cinco) dias úteis",
    "após a Data Efetiva contra entrega da fatura correspondente;",
    "b) 30% com o Início da Obra, no prazo de 5 (cinco) dias úteis contra",
    "entrega da fatura correspondente;",
    "c) 40% com a receção provisória da Obra pelo Cliente, no prazo de",
    "10 (dez) dias úteis contra entrega da fatura correspondente;",
    "d) 10% com o pedido de inspeção e de certificado de exploração,",
    "no prazo de 10 (dez) dias úteis contra entrega da fatura correspondente;",
]


def test_reads_price_and_standard_parcels():
    result = read_contract(make_pdf(HEAD + STANDARD + TAIL))
    assert result.status == "ok", result.messages
    assert result.price == Decimal("123400")
    assert result.milestones == {
        "adjudicacao": Decimal("20"),
        "entrada_obra": Decimal("30"),
        "fim_obra": Decimal("40"),
        "pos_entrega": Decimal("0"),
        "certificado_final": Decimal("10"),
    }
    assert [p.letter for p in result.parcels] == ["a", "b", "c", "d"]


def test_parcel_after_delivery_is_the_fifth_milestone():
    parcels = [
        "a) 15% a título de adiantamento, após a Data Efetiva;",
        "b) 25% com o Início da Obra, contra entrega da fatura;",
        "c) 40% com a receção provisória da Obra pelo Cliente;",
        "d) b) 15% decorridos 30 (trinta) dias após a entrega da Obra, contra entrega da fatura.",
        "e) 5% com o pedido de inspeção e de certificado de exploração;",
    ]
    result = read_contract(make_pdf(HEAD + parcels + TAIL))
    assert result.status == "ok", result.messages
    assert result.milestones["fim_obra"] == Decimal("40")
    assert result.milestones["pos_entrega"] == Decimal("15")
    assert result.milestones["certificado_final"] == Decimal("5")
    assert result.messages == []
    # Outro prazo: fica no mesmo marco, com aviso.
    other = read_contract(make_pdf(HEAD + [p.replace("30 (trinta)", "60 (sessenta)") for p in parcels] + TAIL))
    assert other.milestones["pos_entrega"] == Decimal("15")
    assert any("60 dias" in m for m in other.messages)


def test_unknown_parcel_and_wrong_sum_need_checking():
    parcels = [
        "a) 50% a título de adiantamento;",
        "b) 30% com a entrega dos manuais de formação;",
        "c) 10% com o pedido de inspeção;",
    ]
    result = read_contract(make_pdf(HEAD + parcels + TAIL))
    assert result.status == "verificar"
    assert any("sem marco" in m for m in result.messages)


def test_scanned_or_missing_clause():
    assert read_contract(make_pdf(["Assinado"])).status == "sem_texto"
    no_clause = read_contract(make_pdf(HEAD[:5] + ["Texto do contrato sem cláusula de pagamento. " * 5]))
    assert no_clause.status == "sem_clausula" and no_clause.price == Decimal("123400")


def test_contract_preview_and_save_with_price(api_client):
    project_id = _create(api_client, "Obra Sintética Contrato PDF")
    url = f"/api/projects/{project_id}/costs/payment-terms"
    files = {"file": ("contrato-sintetico.pdf", make_pdf(HEAD + STANDARD + TAIL), "application/pdf")}
    assert api_client.post(f"{url}/contract", files=files, headers=PM).status_code in (403, 404)
    preview = api_client.post(f"{url}/contract", files=files, headers=FIN)
    assert preview.status_code == 200, preview.text
    body = preview.json()
    assert body["status"] == "ok" and body["price"] == "123400" and body["current_sale_price"] is None
    assert body["parcels"][2]["milestone_label"] == "Fim de Obra"

    bad = api_client.post(f"{url}/contract", files={"file": ("x.txt", b"ola", "text/plain")}, headers=FIN)
    assert bad.status_code == 422

    saved = api_client.put(
        url,
        json={
            **{f"{k}_pct": str(v) for k, v in body["milestones"].items()},
            "source": "contrato",
            "file_name": "contrato-sintetico.pdf",
            "sale_price": body["price"],
        },
        headers=CHEFE,
    )
    assert saved.status_code == 200, saved.text
    costs = saved.json()
    assert costs["sale_price"] == "123400.00"
    terms = costs["payment_terms"]
    assert terms["source"] == "contrato" and terms["file_name"] == "contrato-sintetico.pdf"
    assert {m["code"]: m["amount"] for m in terms["milestones"]}["fim_obra"] == "49360.00"
    history = api_client.get(f"/api/projects/{project_id}/history", headers=ADMIN)
    if history.status_code == 200:
        assert "cost.sale_price" in history.text
