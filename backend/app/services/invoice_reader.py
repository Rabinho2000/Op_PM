"""Leitura de faturas, orçamentos e proformas de fornecedores (PDF com texto).

Porta para o servidor as regras do «Extrator de totais de orçamentos» (HTML
usado pela equipa), para o mesmo motor servir o carregamento manual e, mais
tarde, a pasta de proformas da obra no OneDrive:

- total: prefere linhas finais («Total a pagar», «Total documento», «TOTAL
  Euro», «Total c/ IVA») e quadros-resumo; ignora intermédios («Total
  ilíquido», «Subtotal») e, em último caso, usa o maior valor do documento;
- IVA a 23 % como âncora: três valores impressos com base × 0,23 = IVA e
  base + IVA = total resolvem descontos e rótulos estragados;
- «acresce IVA» / «sem IVA» / «excluído de impostos»: o total é sem IVA;
- formatos 1.234,56 / 1 234,56 / 1,234.56; ignora quantidades com unidades;
- data de emissão (evita vencimento/validade), nº do documento, NIF e nome
  do fornecedor (mais o que se aprendeu em registos anteriores, no serviço).

PDFs digitalizados (sem texto) ficam como «sem texto» para preencher à mão.
Nunca segue ligações nem executa nada do PDF; só extrai texto.
"""
from __future__ import annotations

import io
import re
import unicodedata
from dataclasses import dataclass, field
from datetime import date
from decimal import ROUND_HALF_UP, Decimal

MAX_PDF_BYTES = 15 * 1024 * 1024
MAX_PAGES = 30
CENT = Decimal("0.01")
VAT_RATE = Decimal("0.23")

STATUS_OK = "ok"
STATUS_CHECK = "verificar"
STATUS_NO_TEXT = "sem_texto"
STATUS_NO_TOTAL = "sem_total"


class InvoiceReadError(ValueError):
    """O ficheiro não é um PDF que se consiga abrir."""


@dataclass
class InvoiceExtraction:
    status: str
    total: Decimal | None = None  # valor do documento (com IVA, se o tiver)
    vat: Decimal | None = None
    net: Decimal | None = None  # sem IVA
    total_label: str | None = None
    vat_excluded: bool = False  # o documento diz que o IVA acresce
    document_date: date | None = None
    document_number: str | None = None
    kind: str | None = None  # fatura / orçamento / proposta / ...
    supplier_name: str | None = None
    supplier_nif: str | None = None
    notes: list[str] = field(default_factory=list)


# ---------------------------------------------------------------- texto

def label(text: str) -> str:
    """Minúsculas, sem acentos, só letras/dígitos separados por um espaço."""
    text = unicodedata.normalize("NFKD", text)
    text = "".join(ch for ch in text if not unicodedata.combining(ch)).lower()
    return " ".join(re.sub(r"[^a-z0-9%/]+", " ", text).split())


def pdf_lines(content: bytes, *, layout: bool = True) -> list[str]:
    """Linhas de texto do PDF. `layout=False`: texto corrido (contratos a duas colunas)."""
    if len(content) > MAX_PDF_BYTES:
        raise InvoiceReadError("O PDF excede o limite de 15 MB.")
    if not content.lstrip()[:5].startswith(b"%PDF"):
        raise InvoiceReadError("O ficheiro não é um PDF.")
    try:
        from pypdf import PdfReader

        reader = PdfReader(io.BytesIO(content), strict=False)
        if reader.is_encrypted:
            try:
                reader.decrypt("")
            except Exception as exc:  # pypdf levanta tipos variados
                raise InvoiceReadError("O PDF está protegido por palavra-passe.") from exc
        lines: list[str] = []
        for page in reader.pages[:MAX_PAGES]:
            plain = page.extract_text() or ""
            text = (page.extract_text(extraction_mode="layout") or "") if layout else plain
            # O modo «layout» salta texto dentro de formulários (XObject) em
            # alguns PDFs: se o modo simples encontra bem mais, usa-se esse.
            if len(plain.split()) > 1.3 * len(text.split()) + 5:
                text = plain
            # NFKC: ligaduras tipográficas (ﬁ -> fi) e espaços especiais.
            text = unicodedata.normalize("NFKC", text)
            lines.extend(line.rstrip() for line in text.splitlines() if line.strip())
        return lines
    except InvoiceReadError:
        raise
    except MemoryError:
        raise
    except Exception as exc:
        raise InvoiceReadError("Não foi possível ler o PDF.") from exc


# ---------------------------------------------------------------- números

def parse_number(raw: str) -> Decimal | None:
    text = re.sub(r"[€$\s ]|EUR", "", raw, flags=re.IGNORECASE)
    text = re.sub(r"^[^\d\-]+", "", text)
    text = re.sub(r"[^\d.,\-]+$", "", text)
    if not re.search(r"\d", text):
        return None
    has_comma, has_dot = "," in text, "." in text
    if has_comma and has_dot:
        if text.rfind(",") > text.rfind("."):
            text = text.replace(".", "").replace(",", ".")
        else:
            text = text.replace(",", "")
    elif has_comma:
        text = text.replace(".", "").replace(",", ".")
    elif has_dot:
        if text.count(".") > 1 or len(text.split(".")[-1]) == 3:
            text = text.replace(".", "")
    try:
        return Decimal(text).quantize(CENT, rounding=ROUND_HALF_UP)
    except ArithmeticError:
        return None


# Dinheiro = termina em 2 decimais; milhares com . , espaço ou nbsp.
MONEY = re.compile(
    r"(?<![\d.,])(?:€|EUR|\$)?\s?\d{1,3}(?:[.,  ]\d{3})*[.,]\d{2}(?:\s?(?:€|EUR))?(?![.,]?\d)",
    re.IGNORECASE,
)
# Em linhas de total aceita-se também 3 decimais com vírgula (46 248,880).
MONEY_3 = re.compile(r"(?<![\d.,])\d{1,3}(?:[.\u00a0 ]\d{3})*,\d{3}(?![.,]?\d)")
ID_LINE = re.compile(
    r"\b(nif|nipc|n i p c|contribuinte|iban|bic|swift|atcud|matricula|capital social|capital|telef|telefone|tel|"
    r"phone|registo|conserv|www|http|certificad|programa certif|alvara|intrastat|deposito|reg com)\b"
)
UNIT_AFTER = re.compile(r"^(w|wp|kw|kwp|mw|mwp|kwh|kva|kg|kgs|cbm|m3|m2|mm|cm|pcs|pallets?|un|uds|€/wp|eur/wp)\b", re.IGNORECASE)


def money_tokens(line: str, *, exclude_id: bool = False, keep_zero: bool = False, three_decimals: bool = False) -> list[Decimal]:
    if exclude_id and ID_LINE.search(label(line)):
        return []
    found: list[tuple[int, Decimal]] = []
    for match in MONEY.finditer(line):
        rest = line[match.end():].lstrip()
        if rest.startswith("%") or UNIT_AFTER.match(rest) or rest.startswith("/"):
            continue
        value = parse_number(match.group(0))
        if value is not None and (value > 0 or (keep_zero and value == 0)):
            found.append((match.start(), value))
    if three_decimals:
        taken = [range(m.start(), m.end()) for m in MONEY.finditer(line)]
        for match in MONEY_3.finditer(line):
            if any(match.start() in span for span in taken):
                continue
            rest = line[match.end():].lstrip()
            if UNIT_AFTER.match(rest):
                continue
            text = match.group(0).replace(" ", "").replace(" ", "").replace(".", "").replace(",", ".")
            value = Decimal(text).quantize(CENT, rounding=ROUND_HALF_UP)
            if value > 0:
                found.append((match.start(), value))
    return [value for _, value in sorted(found, key=lambda item: item[0])]


# ---------------------------------------------------------------- total

def rank_line(line: str) -> tuple[int, str] | None:
    n = label(line)
    if re.search(r"\btotal iliquido\b", n):
        return 20, "Total ilíquido"
    if re.search(r"\bsub ?total\b|suma y sigue", n):
        return 20, "Subtotal"
    if re.search(r"total mercadoria|mercadoria servico|total descontos?\b", n):
        return 20, "Subtotal"
    if re.search(r"\btotal (de )?iva\b|incidencia|\bbase\b", n):
        return 15, "IVA/Base"
    if re.search(r"total s/? ?iva|total sem iva", n):
        return 30, "Total s/ IVA"
    if re.search(r"total a pagar|valor a pagar", n):
        return 100, "Total a pagar"
    if re.search(r"total (do )?documento|total euro|total eur\b|total \( eur \)|importe final|total final|\bneto\b", n):
        return 100, "Total final"
    if re.search(r"total c/? ?iva|total com iva|iva incl", n):
        return 90, "Total c/ IVA"
    if re.search(r"valor total|montante total|total geral|valor global|total orcamento|total da proposta|total proposta", n):
        return 80, "Valor total"
    if re.search(r"\btotal\b", n):
        return 60, "Total"
    return None


ITEM_HEADER = re.compile(
    r"\b(ref|ean|peso|weight|partida|arancel|nomenclatura|qty|qtd|uds|descri\w*|artigo|designacao|cantidad|codigo|"
    r"pos|precio ud|item|quantidade|quantity)\b"
)
TOTAL_HEADER = re.compile(r"\b(total|neto|net|valor liquido|importe total|total amount|importe)\b")


@dataclass
class _Candidate:
    value: Decimal
    rank: int
    kind: str
    order: int


def _candidates(lines: list[str]) -> list[_Candidate]:
    out: list[_Candidate] = []
    max_value: Decimal | None = None
    for i, line in enumerate(lines):
        for value in money_tokens(line, exclude_id=True):
            if max_value is None or value > max_value:
                max_value = value
        ranked = rank_line(line)
        if ranked:
            values = money_tokens(line, three_decimals=True)
            # Valor na linha do rótulo ou, se o rótulo está sozinho, na seguinte.
            if not values and i + 1 < len(lines) and not rank_line(lines[i + 1]):
                values = money_tokens(lines[i + 1], three_decimals=True)
            if values:
                out.append(_Candidate(values[-1] if ranked[0] >= 60 else max(values), ranked[0], ranked[1], i))
        lab = label(line)
        # Quadro-resumo: cabeçalho com «total» sem valores -> último valor da linha seguinte com dinheiro.
        if TOTAL_HEADER.search(lab) and not ITEM_HEADER.search(lab) and not re.search(r"\d", line):
            for j in range(i + 1, min(i + 4, len(lines))):
                values = money_tokens(lines[j])
                if values:
                    out.append(_Candidate(values[-1], 95, "Total (resumo)", j))
                    break
    if max_value is not None:
        out.append(_Candidate(max_value, 10, "Maior valor", 10**9))
    return out


def _pick(cands: list[_Candidate]) -> _Candidate | None:
    if not cands:
        return None
    return sorted(cands, key=lambda c: (c.rank, c.order), reverse=True)[0]


# ---------------------------------------------------------------- IVA

def _vat_rank(line: str) -> int | None:
    n = re.sub(r"\bi v a\b", "iva", label(line))
    if re.search(r"iva incl|base iva|iva\+ec|iva ec|vat base|vat\+ec|incidencia|especificacao|desglose|tax details|"
                 r"discount details|acresce|taxa legal|excluid", n):
        return None
    if re.search(r"\btotal (de |do |da )?iva\b", n):
        return 100
    if re.search(r"\bimporte iva\b|\bvat amount\b|\bvalor (do )?iva\b", n):
        return 90
    if re.search(r"\bmas iva\b", n):
        return 70
    if re.search(r"^iva\b|\biva\s*\(|\biva \d", n):
        return 60
    if re.search(r"\biva\b|\bvat\b", n):
        return 45
    return None


def _extract_vat(lines: list[str]) -> Decimal | None:
    best: tuple[int, int, Decimal] | None = None
    for i, line in enumerate(lines):
        rank = _vat_rank(line)
        if rank is None:
            continue
        values = money_tokens(line, keep_zero=True)
        if not values:
            continue
        candidate = (rank, i, values[-1])
        if best is None or candidate[:2] > best[:2]:
            best = candidate
    return best[2] if best else None


def _close(a: Decimal, b: Decimal, tol: Decimal = Decimal("0.05")) -> bool:
    return abs(a - b) <= tol


def _vat_triple(lines: list[str]) -> tuple[Decimal, Decimal, Decimal] | None:
    """(base, IVA, total) impressos com base × 0,23 = IVA, confirmados por rótulos."""
    tokens = sorted({v for line in lines for v in money_tokens(line, exclude_id=True)})

    def has(value: Decimal) -> bool:
        return any(_close(t, value) for t in tokens)

    def on_labeled(amount: Decimal, pattern: str) -> bool:
        return any(
            re.search(pattern, label(line)) and any(_close(v, amount) for v in money_tokens(line, exclude_id=True))
            for line in lines
        )

    best = None
    for base in tokens:
        vat = (base * VAT_RATE).quantize(CENT, rounding=ROUND_HALF_UP)
        total = base + vat
        if vat < CENT or not (has(vat) and has(total)):
            continue
        total_labeled = on_labeled(total, r"tota|importe|a pagar|montant|fatur|factur|document")
        vat_labeled = on_labeled(vat, r"\biva\b|\bvat\b|i v a")
        base_labeled = on_labeled(base, r"base|incid|mercadoria|servic|\bneto\b|liquido|tribut")
        if not (total_labeled or (vat_labeled and base_labeled)):
            continue
        if best is None or total > best[2]:
            best = (base, vat, total)
    return best


def _vat_anchor(lines: list[str], vat: Decimal, picked: Decimal | None) -> tuple[Decimal, Decimal] | None:
    """Com o IVA lido, procura a base e o total impressos mais próximos de IVA/0,23."""
    if vat <= 0:
        return None
    base_target = vat / VAT_RATE
    total_target = base_target + vat
    pool = [v for line in lines for v in money_tokens(line, exclude_id=True)]
    if not pool:
        return None

    def closest(target: Decimal) -> Decimal | None:
        value = min(pool, key=lambda v: abs(v - target))
        return value if abs(value - target) <= max(Decimal("0.05"), target * Decimal("0.012")) else None

    base, total = closest(base_target), closest(total_target)
    if base is not None and total is None:
        total = base + vat
    if total is not None and base is None:
        base = total - vat
    if base is None or total is None:
        if picked is not None and abs(picked - total_target) <= max(Decimal("0.5"), total_target * Decimal("0.03")):
            return picked, picked - vat
        return None
    return total, base


VAT_EXCLUDED = re.compile(
    r"acresce(m)? (de )?iva|acrescid[oa]s? de iva|iva (a|à) taxa legal|precos? sem iva|valores? sem iva|valor sem iva|"
    r"autoliquidacao|reverse charge|inversion del sujeto pasivo|isento de iva|"
    r"excluid[oa] de impostos|nao inclui iva|iva nao incluido|sem iva incluido|plus vat|vat not included|iva no incluido"
)


# ---------------------------------------------------------------- data, nº, fornecedor

MONTHS_PT = {
    "janeiro": 1, "fevereiro": 2, "marco": 3, "abril": 4, "maio": 5, "junho": 6, "julho": 7,
    "agosto": 8, "setembro": 9, "outubro": 10, "novembro": 11, "dezembro": 12,
}


def _label_before(line: str, start: int) -> str:
    """Só o último rótulo antes da data (até ao valor/data anterior)."""
    return re.split(r"\d", label(line[max(0, start - 40):start]))[-1]


def _extract_date(lines: list[str]) -> date | None:
    avoid = re.compile(r"venc|expira|validade|\bdue\b|caduc|hasta|limite|vencimiento|carga|entrega|valid|proposta cliente")
    strong = re.compile(r"emiss|emitido|issue date|fecha de emision")
    date_word = re.compile(r"\bdata\b|\bdate\b|fecha|datum")
    doc_word = re.compile(r"factura|fatura|invoice|orcamento|\bquote\b|proposta")
    cands: list[tuple[int, int, date]] = []

    def push(d: int, m: int, y: int, score: int, order: int) -> None:
        if y < 100:
            y += 2000
        if 2000 <= y <= 2099:
            try:
                cands.append((score, -order, date(y, m, d)))
            except ValueError:
                pass

    def score_of(context: str, fallback: str) -> int:
        """Rótulo imediatamente antes da data; sem rótulo, a linha/cabeçalho."""
        for text in (context, fallback):
            score = 0
            if strong.search(text):
                score += 3
            if date_word.search(text):
                score += 2
            if avoid.search(text):
                score -= 3
            if score or text is fallback:
                return score
        return 0

    for i, line in enumerate(lines):
        n = label(line)
        prev = label(lines[i - 1]) if i else ""
        bonus = 1 if doc_word.search(n) else 0

        fallback = n if (date_word.search(n) or strong.search(n) or avoid.search(n)) else prev
        for m in re.finditer(r"(?<!\d)(\d{4})[/.\-](\d{1,2})[/.\-](\d{1,2})(?!\d)", line):
            push(int(m.group(3)), int(m.group(2)), int(m.group(1)), score_of(_label_before(line, m.start()), fallback) + bonus, i)
        for m in re.finditer(r"(?<!\d)(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2,4})(?!\d)", line):
            push(int(m.group(1)), int(m.group(2)), int(m.group(3)), score_of(_label_before(line, m.start()), fallback) + bonus, i)
        for m in re.finditer(r"\b(\d{1,2}) de ([a-z]+) de (\d{4})\b", n):
            if m.group(2) in MONTHS_PT:
                push(int(m.group(1)), MONTHS_PT[m.group(2)], int(m.group(3)), score_of("", fallback) + bonus + 1, i)
    if not cands:
        return None
    return max(cands)[2]


KINDS = (
    ("nota de credito", "Nota de crédito"),
    ("fatura recibo", "Fatura-recibo"),
    ("factura", "Fatura"),
    ("fatura", "Fatura"),
    ("invoice", "Fatura"),
    ("proforma", "Proforma"),
    ("pro forma", "Proforma"),
    ("orcamento", "Orçamento"),
    ("presupuesto", "Orçamento"),
    ("quote", "Orçamento"),
    ("proposta", "Proposta"),
    ("encomenda", "Encomenda"),
)

DOC_NUMBER = re.compile(
    r"(?:fatura|factura|or[cç]amento|proposta|proforma|encomenda|nota de cr[eé]dito|invoice|presupuesto|documento)"
    r"\s*(?:n\.?\s*[º°o]\.?|n\s*º|nº|no\.?|n\.\s*º|número|numero)\s*:?\s*([A-Z0-9][A-Z0-9 ./_\-]{0,40}[A-Z0-9])",
    re.IGNORECASE,
)
DOC_NUMBER_BEFORE = re.compile(
    r"(?:n\.?\s*[º°]|nº)\s*(?:de\s+)?(?:fatura|factura|or[cç]amento|proposta|encomenda)\s*:?\s*([A-Z0-9][A-Z0-9./_\-]{1,40})",
    re.IGNORECASE,
)
DOC_CODE = re.compile(r"\b((?:FT|FR|FS|NC|OR|ORC|PF|PO|PR|VP|VO)[ .]?\d{2,4}[A-Z0-9]*[/.\-][A-Z0-9./\-]{1,30})\b")


def _first_column(text: str) -> str:
    """Corta no primeiro espaço duplo (colunas do layout)."""
    return re.split(r"\s{2,}", text.strip())[0].strip(" .:-")


def _extract_number(lines: list[str]) -> str | None:
    for line in lines[:60]:
        for pattern in (DOC_NUMBER_BEFORE, DOC_NUMBER):
            match = pattern.search(line)
            if match:
                value = _first_column(match.group(1))
                if re.search(r"\d", value) and len(value) >= 2:
                    return value[:100]
    for line in lines[:30]:
        match = re.search(r"\b(?:fatura|factura|invoice|proforma)\s+((?:[A-Z]{1,4}\s?)?\d[\w]*[/\-.][\w/\-.]*\d)", line, re.IGNORECASE)
        if match:
            return match.group(1)[:100]
    for line in lines[:12]:
        match = re.match(r"\s*(?:n\.?\s*º|nº)\s*:?\s*([A-Z0-9][A-Z0-9./_\-]{1,40})", line, re.IGNORECASE)
        if match and re.search(r"\d", match.group(1)):
            return match.group(1)[:100]
    for line in lines[:60]:
        match = DOC_CODE.search(line)
        if match:
            return match.group(1)[:100]
    return None


def _extract_kind(lines: list[str]) -> str | None:
    head = label(" ".join(lines[:25]))
    found = [(head.find(needle), kind) for needle, kind in KINDS if needle in head]
    return min(found)[1] if found else None


def valid_pt_nif(nif: str) -> bool:
    if not re.fullmatch(r"[1235689]\d{8}", nif):
        return False
    total = sum(int(d) * w for d, w in zip(nif[:8], range(9, 1, -1)))
    check = 11 - total % 11
    return int(nif[8]) == (0 if check >= 10 else check)


NIF_LABEL = re.compile(r"\b(nif|nipc|n i p c|contribuinte|vat|cif|tax id|matricula)\b")


def _extract_nifs(lines: list[str], own: set[str]) -> list[str]:
    found: list[str] = []
    for line in lines:
        if not NIF_LABEL.search(label(line)):
            continue
        for match in re.finditer(r"(?<![\w])(?:PT\s?)?(\d{3} ?\d{3} ?\d{3})(?![\d])", line):
            nif = match.group(1).replace(" ", "")
            if valid_pt_nif(nif) and nif not in own and nif not in found:
                found.append(nif)
        for match in re.finditer(r"(?<![\w])(?:ES)?([A-HJNP-SUVW]\d{7}[0-9A-J])(?!\w)", line):
            vat = "ES" + match.group(1)
            if vat not in found:
                found.append(vat)
    return found


_UPPER_WORD = r"[A-ZÀ-Ý0-9&][\wÀ-ÿ&.'\-]*"
COMPANY = re.compile(
    rf"({_UPPER_WORD}(?:[ ,\-]{{1,4}}(?:{_UPPER_WORD}|de|da|do|das|dos|e|y|del)){{0,8}}[ ,\-]{{1,4}}"
    r"(?:Unip\.?[ ,]{1,2})?(?:LDA|Lda|lda|S\.A\.|SA|S\.L\.U?\.?|SL|SLU|Unipessoal|UNIPESSOAL)\.?)(?![\w])"
)


def _extract_supplier(lines: list[str], own_names: tuple[str, ...]) -> str | None:
    for line in lines:
        # Junta colunas só à volta de « - » e « , » (nome partido pelo layout).
        line = re.sub(r"\s{2,}(?=[,\-])|(?<=[,\-])\s{2,}", " ", line)
        for part in re.split(r"\s{2,}", line):
            match = COMPANY.search(part)
            if not match:
                continue
            name = re.sub(r"\s+,", ",", re.sub(r"\s{2,}", " ", match.group(1))).strip(" ,-\"")
            key = label(name)
            if any(own in key for own in own_names) or len(key) < 4:
                continue
            if re.match(r"^(e |a |o |da |de |do |pela |para |na |no )", key):
                continue
            return name[:200]
    return None


# ---------------------------------------------------------------- tudo junto

def read_invoice(
    content: bytes, *, own_nifs: set[str] | None = None, own_names: tuple[str, ...] = ("solcor",)
) -> InvoiceExtraction:
    lines = pdf_lines(content)
    text_size = sum(len(line.strip()) for line in lines)
    if text_size < 40 or (text_size < 150 and not any(money_tokens(line) for line in lines)):
        return InvoiceExtraction(status=STATUS_NO_TEXT, notes=["PDF digitalizado ou sem texto: preencha à mão."])
    own_nifs = own_nifs or set()
    result = InvoiceExtraction(
        status=STATUS_NO_TOTAL,
        document_date=_extract_date(lines),
        document_number=_extract_number(lines),
        kind=_extract_kind(lines),
        supplier_name=_extract_supplier(lines, own_names),
    )
    nifs = _extract_nifs(lines, own_nifs)
    result.supplier_nif = nifs[0] if nifs else None
    result.vat_excluded = any(VAT_EXCLUDED.search(label(line)) for line in lines)

    picked = _pick(_candidates(lines))
    triple = _vat_triple(lines)
    if triple:
        base, vat, total = triple
        result.total, result.vat, result.net = total, vat, base
        result.total_label = "IVA 23 % (base + IVA = total)"
        result.status = STATUS_OK
        return result
    vat = _extract_vat(lines)
    if picked is None:
        result.notes.append("Sem total no documento (p. ex. orçamento com preço unitário): indique o valor à mão.")
        return result
    result.total, result.total_label = picked.value, picked.kind
    # Com «acresce IVA», o total do documento é sem IVA mesmo sem rótulo (o
    # maior valor de um orçamento é o total); sem isso, o maior valor é palpite.
    result.status = STATUS_OK if picked.rank >= 60 or result.vat_excluded else STATUS_CHECK
    if vat and vat > 0:
        anchored = _vat_anchor(lines, vat, picked.value)
        if anchored:
            result.total, result.net = anchored
            result.vat = vat
            return result
        result.vat = vat
        result.net = picked.value - vat if picked.value > vat else picked.value
        result.status = STATUS_CHECK
        return result
    result.vat = Decimal("0.00")
    result.net = picked.value
    if vat is None and not result.vat_excluded:
        # Orçamentos e faturas intracomunitárias vêm sem IVA discriminado.
        result.notes.append("O documento não indica IVA: considerado sem IVA.")
    return result
