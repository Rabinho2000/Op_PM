"""Leitura do contrato de empreitada (PDF): preço e % faturada em cada marco.

O modelo Solcor tem, nas Condições Particulares, «PREÇO: 174 000 € (…)» e,
nas Condições Gerais, a cláusula «CONDIÇÕES E FORMA DE PAGAMENTO» com as
parcelas por alíneas, por exemplo:

    a) 20% a título de adiantamento, … após a Data Efetiva …
    b) 30% com o Início da Obra, …
    c) 40% com a receção provisória da Obra pelo Cliente, …
    d) 10% com o pedido de inspeção e de certificado de exploração, …

Cada parcela é associada a um marco da app (Adjudicação, Entrada de Obra, Fim
de Obra, 30 dias após entrega, Certificado final). Uma parcela «N dias após a
entrega da Obra» vai para o marco «30 dias após entrega» (aviso se N ≠ 30). O resultado é sempre revisto por quem grava.
PDFs digitalizados (sem texto) não são lidos: preenche-se à mão.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from decimal import Decimal, InvalidOperation

from app.models.project_payments import PAYMENT_MILESTONE_LABELS, PAYMENT_MILESTONES, POST_DELIVERY_DAYS
from app.services.invoice_reader import InvoiceReadError, label, parse_number, pdf_lines

STATUS_OK = "ok"
STATUS_CHECK = "verificar"
STATUS_NO_TEXT = "sem_texto"
STATUS_NO_CLAUSE = "sem_clausula"

ContractReadError = InvoiceReadError

PRICE = re.compile(r"\bpre[çc]o(?:\s+(?:global|do\s+contrato|total))?\s*:\s*(?:eur\s*)?([\d][\d . ]*(?:,\d{1,2})?)\s*(?:€|eur)", re.IGNORECASE)
CLAUSE_START = re.compile(r"condi[çc][õo]es\s+e\s+forma\s+de\s+pagamento|forma\s+de\s+pagamento|condi[çc][õo]es\s+de\s+pagamento\s*\n", re.IGNORECASE)
# Fim da cláusula: o título numerado seguinte («6. GARANTIA …»).
CLAUSE_END = re.compile(r"\n\s*\d{1,2}\.\s+[A-ZÀ-Ý][A-ZÀ-Ý ]{4,}")
ITEM = re.compile(r"(?:^|\s)([a-h])\)\s+")
PCT = re.compile(r"(\d{1,3}(?:[.,]\d{1,2})?)\s*%")

# Ordem de teste: o primeiro que bate decide o marco (texto normalizado por `label`).
RULES: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("certificado_final", re.compile(r"\b(inspec|certificad|certificacao|licenca de explora|exploracao|rececao definitiva)")),
    ("adjudicacao", re.compile(r"\b(adiantamento|adjudicac|assinatura|data efetiva|sinal)")),
    ("entrada_obra", re.compile(r"\b(inicio d[ao]s? (obra|trabalhos)|entrada em obra|arranque|consignac|mobilizac|chegada d[oe]s? (material|equipamento))")),
    ("fim_obra", re.compile(r"\b(rececao provisoria|conclusao d[ao]s? (obra|trabalhos)|fim d[ao]s? (obra|trabalhos)|entrega d[ao] obra|entrada em funcionamento|ligacao a rede)")),
)
DEFERRED = re.compile(r"\b(\d+)(?: [a-z]+)? dias (?:uteis )?(?:apos|depois d[ae]) (?:a |o )?(?:entrega|rececao provisoria|conclusao)")


@dataclass
class ContractParcel:
    letter: str
    pct: Decimal
    text: str
    milestone: str | None
    note: str | None = None


@dataclass
class ContractExtraction:
    status: str
    price: Decimal | None = None
    parcels: list[ContractParcel] = field(default_factory=list)
    # % por marco (soma das parcelas de cada um); só com a cláusula lida.
    milestones: dict[str, Decimal] = field(default_factory=dict)
    total_pct: Decimal | None = None
    messages: list[str] = field(default_factory=list)


def _price(text: str) -> Decimal | None:
    for match in PRICE.finditer(text):
        raw = match.group(1).replace(" ", " ").strip()
        # «174 000» / «417.495» / «45 563,50»: espaços e pontos são milhares.
        if re.fullmatch(r"\d{1,3}(?:[ .]\d{3})+(?:,\d{1,2})?|\d+(?:,\d{1,2})?", raw):
            try:
                return Decimal(raw.replace(" ", "").replace(".", "").replace(",", "."))
            except InvalidOperation:
                continue
        value = parse_number(raw.replace(" ", ""))
        if value is not None:
            return value
    return None


def _clause(text: str) -> str | None:
    # A primeira ocorrência costuma ser a remissão nas Condições Particulares
    # («As descritas na Cláusula 5. Condições e Forma de Pagamento»): usa-se a
    # ocorrência seguida de alíneas com percentagens.
    for start in CLAUSE_START.finditer(text):
        body = text[start.end() : start.end() + 6000]
        end = CLAUSE_END.search(body)
        if end:
            body = body[: end.start()]
        if ITEM.search(body) and PCT.search(body):
            return body
    return None


def _milestone(normalized: str) -> str | None:
    for code, rule in RULES:
        if rule.search(normalized):
            return code
    return None


def _parcels(clause: str) -> list[ContractParcel]:
    flat = " ".join(clause.split())
    marks = list(ITEM.finditer(flat))
    parcels: list[ContractParcel] = []
    for index, mark in enumerate(marks):
        end = marks[index + 1].start() if index + 1 < len(marks) else len(flat)
        item = flat[mark.end() : end].strip()
        # «d) b) 15% decorridos …»: alínea repetida por engano no contrato.
        item = re.sub(r"^(?:[a-h]\)\s*)+", "", item)
        pct = PCT.match(item) or PCT.search(item[:40])
        if not pct:
            continue
        value = Decimal(pct.group(1).replace(",", "."))
        normalized = label(item)
        code = _milestone(normalized)
        note = None
        deferred = DEFERRED.search(normalized)
        # «15% decorridos 30 dias após a entrega da Obra»: o 5.º marco. Não
        # confundir com «com a receção provisória …, no prazo de 10 dias».
        if deferred and code in (None, "fim_obra"):
            code = "pos_entrega"
            days = int(deferred.group(1))
            if days != POST_DELIVERY_DAYS:
                note = f"{days} dias após a entrega: a app fatura este marco {POST_DELIVERY_DAYS} dias depois da entrega."
        parcels.append(ContractParcel(letter=mark.group(1), pct=value, text=item[:300], milestone=code, note=note))
    return parcels


def read_contract(content: bytes) -> ContractExtraction:
    """Lê preço e parcelas de pagamento. Levanta `ContractReadError` se não for um PDF legível."""
    lines = pdf_lines(content, layout=False)
    text = "\n".join(lines)
    if len(text.split()) < 30:
        return ContractExtraction(
            status=STATUS_NO_TEXT,
            messages=["O PDF não tem texto (digitalizado, por exemplo o contrato assinado): use o PDF original ou preencha à mão."],
        )
    result = ContractExtraction(status=STATUS_OK, price=_price(text))
    if result.price is None:
        result.messages.append("Não foi encontrado o preço do contrato.")
    clause = _clause(text)
    if clause is None:
        result.status = STATUS_NO_CLAUSE
        result.messages.append("Não foi encontrada a cláusula «Condições e forma de pagamento» com percentagens.")
        return result
    result.parcels = _parcels(clause)
    totals = {code: Decimal("0") for code in PAYMENT_MILESTONES}
    for parcel in result.parcels:
        if parcel.milestone is None:
            result.messages.append(f"Parcela {parcel.letter}) de {parcel.pct}% sem marco correspondente: «{parcel.text[:80]}».")
            continue
        totals[parcel.milestone] += parcel.pct
        if parcel.note:
            result.messages.append(f"Parcela {parcel.letter}) {parcel.note}")
    result.milestones = totals
    result.total_pct = sum((p.pct for p in result.parcels), Decimal("0"))
    mapped = sum(totals.values(), Decimal("0"))
    if not result.parcels:
        result.status = STATUS_NO_CLAUSE
        result.messages.append("A cláusula de pagamento não tem parcelas em %.")
    elif mapped != 100:
        result.status = STATUS_CHECK
        result.messages.append(f"As parcelas associadas a marcos somam {mapped}% (não 100%).")
    elif result.price is None or any(p.milestone is None for p in result.parcels):
        result.status = STATUS_CHECK
    return result


def describe(milestones: dict[str, Decimal]) -> str:
    return " · ".join(f"{PAYMENT_MILESTONE_LABELS[c]} {milestones.get(c, 0)}%" for c in PAYMENT_MILESTONES)
