"""Material a enviar para obra: os grupos que o PM tem de definir em cada
projeto (lista fixa, por esta ordem). Cada grupo corresponde a categorias do
catálogo de inventário. Material elétrico em peças soltas (disjuntores,
conectores, cabo AC, consumíveis) não se envia por obra: vai dentro do
Quadro FV, por isso não pertence a nenhum grupo e não pode ser escolhido no
projeto.
"""
from __future__ import annotations

from dataclasses import dataclass

from app.utils.text import alnum_casefold_key


@dataclass(frozen=True)
class MaterialGroup:
    key: str
    label: str
    categories: tuple[str, ...]
    parent: str | None = None


MATERIAL_GROUPS: tuple[MaterialGroup, ...] = (
    MaterialGroup("paineis", "Painéis", ("Painéis",)),
    MaterialGroup("estrutura", "Estrutura", ("Estruturas",)),
    MaterialGroup("lastro", "Lastro", ("Lastro",), parent="estrutura"),
    MaterialGroup("cabo_dc", "Cabo DC", ("Cabos DC",)),
    MaterialGroup("inversores", "Inversores", ("Inversores",)),
    MaterialGroup("baterias", "Baterias", ("Baterias",)),
    MaterialGroup("quadro_backup", "Quadro de backup (Gateway)", ("Quadros de backup (Gateway)",)),
    MaterialGroup("carregadores_ve", "Carregadores VE", ("Carregadores VE",)),
    MaterialGroup("quadro_fv", "Quadro FV", ("Quadros FV",)),
    MaterialGroup("contador_producao", "Contador de produção", ("Contadores de produção",)),
    MaterialGroup("linha_vida", "Placas de linha de vida", ("Linha de vida",)),
)

GROUP_KEYS = frozenset(group.key for group in MATERIAL_GROUPS)

_BY_CATEGORY_KEY = {
    alnum_casefold_key(category): group for group in MATERIAL_GROUPS for category in group.categories
}


def group_for_category(category: str | None) -> MaterialGroup | None:
    if not category:
        return None
    return _BY_CATEGORY_KEY.get(alnum_casefold_key(category))
