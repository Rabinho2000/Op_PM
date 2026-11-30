"""Leitura do Excel do Financial de uma obra ("Financial_Automatic_as sold.xlsm").

Fica em `2 - Financials/1 - Financial Excel/` na pasta OneDrive de cada obra.
Lê só valores já calculados (nunca executa macros nem segue ligações):

- folha `CONCILIAÇÃO CUSTOS`: uma linha por categoria do Financial
  (`1_solar_panels` … `20_Transport`) com o custo associado, e a linha `TOTAL`;
- preço de venda: `Preço cliente` (folha `PV_project`) ou, na falta dele,
  `Investimento` (folha `INPUTS_PROPOSTA`);
- nome do cliente (`Cliente`, folha `INPUTS_PROPOSTA`), só para confirmar que
  o ficheiro é da obra certa. Não é guardado.

Procura-se pelos rótulos, não por posições fixas, para resistir a linhas
acrescentadas. O ficheiro real tem ~13 MB e ~95 MB descomprimidos (há uma folha
de 70 MB que nunca é aberta): os limites abaixo deixam margem para isso.
"""
from __future__ import annotations

import io
import unicodedata
import zipfile
from dataclasses import dataclass, field
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from xml.etree import ElementTree as ET

from app.models.project_costs import COST_CATEGORIES

MAX_UPLOAD_BYTES = 25 * 1024 * 1024
MAX_UNCOMPRESSED_BYTES = 300 * 1024 * 1024
MAX_MEMBER_BYTES = 150 * 1024 * 1024
MAX_ZIP_MEMBERS = 2048
# Razão de compressão máxima por componente (o real não passa de ~40).
MAX_COMPRESSION_RATIO = 250

COSTS_SHEET = "CONCILIACAO CUSTOS"
# (folha, rótulo) por ordem de preferência.
SALE_PRICE_LABELS = (("PV_PROJECT", "PRECO CLIENTE"), ("INPUTS_PROPOSTA", "INVESTIMENTO"))
CLIENT_LABEL = ("INPUTS_PROPOSTA", "CLIENTE")
# Até onde se procura em cada folha (as zonas úteis estão no topo).
SCAN_ROWS = 300
SCAN_COLS = 30

CENT = Decimal("0.01")
_CODES_BY_KEY = {code.casefold(): code for code in COST_CATEGORIES}


class FinancialExcelError(ValueError):
    """O ficheiro não é um Excel do Financial que se consiga ler."""


@dataclass
class FinancialExcelData:
    categories: dict[str, Decimal]
    sale_price: Decimal | None
    file_total: Decimal | None
    client_name: str | None
    warnings: list[str] = field(default_factory=list)

    @property
    def expected_cost_total(self) -> Decimal:
        return sum(self.categories.values(), Decimal("0"))


def _key(value: object) -> str:
    text = unicodedata.normalize("NFKD", str(value))
    text = "".join(ch for ch in text if not unicodedata.combining(ch))
    return " ".join(text.upper().split())


def _money(value: object) -> Decimal | None:
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, (int, float, Decimal)):
        try:
            return Decimal(str(value)).quantize(CENT, rounding=ROUND_HALF_UP)
        except InvalidOperation:
            return None
    return None


def _zip_safety_check(content: bytes) -> None:
    if len(content) > MAX_UPLOAD_BYTES:
        raise FinancialExcelError("O ficheiro excede o limite de 25 MB.")
    try:
        with zipfile.ZipFile(io.BytesIO(content)) as archive:
            infos = archive.infolist()
            if len(infos) > MAX_ZIP_MEMBERS:
                raise FinancialExcelError("O Excel contém demasiados componentes.")
            total = 0
            seen: set[str] = set()
            for info in infos:
                name = info.filename
                if name in seen or name.startswith("/") or ".." in name.split("/"):
                    raise FinancialExcelError("Estrutura do ficheiro inválida.")
                seen.add(name)
                if info.file_size < 0 or info.file_size > MAX_MEMBER_BYTES:
                    raise FinancialExcelError("Um componente do Excel excede o limite permitido.")
                if info.file_size > 1024 * 1024 and info.file_size > MAX_COMPRESSION_RATIO * max(info.compress_size, 1):
                    raise FinancialExcelError("Um componente do Excel tem uma compressão anormal.")
                total += info.file_size
                if total > MAX_UNCOMPRESSED_BYTES:
                    raise FinancialExcelError("O conteúdo descomprimido do Excel excede o limite permitido.")
            if "xl/workbook.xml" not in seen:
                raise FinancialExcelError("O ficheiro não é um Excel (.xlsx/.xlsm).")
    except zipfile.BadZipFile as exc:
        raise FinancialExcelError("O ficheiro não é um Excel (.xlsx/.xlsm).") from exc


def _sheet(workbook, wanted: str):
    for name in workbook.sheetnames:
        if _key(name) == wanted:
            return workbook[name]
    return None


def _rows(sheet) -> list[list[object]]:
    return [list(row) for row in sheet.iter_rows(min_row=1, max_row=SCAN_ROWS, max_col=SCAN_COLS, values_only=True)]


def _value_right_of(rows: list[list[object]], label: str, *, numeric: bool) -> tuple[bool, object]:
    """(rótulo encontrado, primeiro valor à direita do rótulo, até 3 células)."""
    for row in rows:
        for index, cell in enumerate(row):
            if isinstance(cell, str) and _key(cell) == label:
                for value in row[index + 1 : index + 4]:
                    if numeric and _money(value) is not None:
                        return True, _money(value)
                    if not numeric and isinstance(value, str) and value.strip():
                        return True, value.strip()
                return True, None
    return False, None


def parse_financial_excel(content: bytes) -> FinancialExcelData:
    _zip_safety_check(content)
    try:
        import openpyxl

        workbook = openpyxl.load_workbook(io.BytesIO(content), read_only=True, data_only=True, keep_links=False)
    except Exception as exc:  # openpyxl levanta tipos variados para ficheiros estragados
        if isinstance(exc, (MemoryError, KeyboardInterrupt)):
            raise
        raise FinancialExcelError("Não foi possível abrir o Excel.") from exc

    try:
        return _parse_workbook(workbook)
    except FinancialExcelError:
        raise
    except (ET.ParseError, KeyError, IndexError, ValueError, TypeError, zipfile.BadZipFile) as exc:
        raise FinancialExcelError("Não foi possível ler o Excel.") from exc
    finally:
        workbook.close()


def _parse_workbook(workbook) -> FinancialExcelData:
    warnings: list[str] = []
    costs_sheet = _sheet(workbook, COSTS_SHEET)
    if costs_sheet is None:
        raise FinancialExcelError("O Excel não tem a folha «CONCILIAÇÃO CUSTOS». É o Excel do Financial da obra?")

    categories: dict[str, Decimal] = {}
    file_total: Decimal | None = None
    no_value: list[str] = []
    for row in _rows(costs_sheet):
        for index, cell in enumerate(row):
            if not isinstance(cell, str):
                continue
            code = _CODES_BY_KEY.get(cell.strip().casefold())
            is_total = _key(cell) == "TOTAL"
            if code is None and not is_total:
                continue
            amount = next((m for m in (_money(v) for v in row[index + 1 : index + 4]) if m is not None), None)
            if is_total:
                file_total = amount
            elif amount is None:
                no_value.append(code or "")
            elif amount < 0:
                raise FinancialExcelError(f"Custo negativo na categoria {code}.")
            elif code in categories:
                raise FinancialExcelError(f"A categoria {code} aparece mais do que uma vez.")
            else:
                categories[code or ""] = amount
            break

    if not categories:
        if no_value:
            raise FinancialExcelError(
                "A folha «CONCILIAÇÃO CUSTOS» não tem valores calculados. Abra o ficheiro no Excel, guarde-o e volte a tentar."
            )
        raise FinancialExcelError("A folha «CONCILIAÇÃO CUSTOS» não tem as categorias do Financial (1_solar_panels, …).")
    missing = [code for code in COST_CATEGORIES if code not in categories]
    if missing:
        warnings.append("Categorias sem valor no Excel (ficam como estão): " + ", ".join(missing) + ".")
    total = sum(categories.values(), Decimal("0"))
    if file_total is not None and abs(file_total - total) > CENT:
        warnings.append(f"O TOTAL do Excel ({file_total}) não bate com a soma das categorias ({total}).")

    sale_candidates: list[tuple[str, Decimal]] = []
    for sheet_key, label in SALE_PRICE_LABELS:
        sheet = _sheet(workbook, sheet_key)
        if sheet is None:
            continue
        found, value = _value_right_of(_rows(sheet), label, numeric=True)
        if found and isinstance(value, Decimal):
            sale_candidates.append((label, value))
    sale_price = sale_candidates[0][1] if sale_candidates else None
    if sale_price is None:
        warnings.append("Preço de venda não encontrado («Preço cliente» / «Investimento»): fica como está.")
    elif sale_price < 0:
        raise FinancialExcelError("O preço de venda no Excel é negativo.")
    elif len(sale_candidates) > 1 and abs(sale_candidates[1][1] - sale_price) > CENT:
        warnings.append(
            f"«Preço cliente» ({sale_price}) e «Investimento» ({sale_candidates[1][1]}) são diferentes; usa-se o «Preço cliente»."
        )

    client_name = None
    client_sheet = _sheet(workbook, CLIENT_LABEL[0])
    if client_sheet is not None:
        _, value = _value_right_of(_rows(client_sheet), CLIENT_LABEL[1], numeric=False)
        client_name = str(value)[:200] if value else None

    return FinancialExcelData(
        categories=categories,
        sale_price=sale_price,
        file_total=file_total,
        client_name=client_name,
        warnings=warnings,
    )
