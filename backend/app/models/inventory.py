"""Inventário como livro de movimentos, não como total editável.

O stock atual de um item é sempre calculado a partir da soma de
`InventoryMovement` (entrada/saída/reserva/consumo/devolução/ajuste/trânsito)
— não existe uma coluna `stock_atual` editável diretamente. Isto cumpre a
regra explícita do pedido: "Stock deve ser calculado através de movimentos,
reservas, entradas, consumos e ajustes." Ver `app/services/inventory.py`
para o cálculo e as regras de negócio (reserva/consumo/libertação/devolução
— ver docs/INVENTORY_RULES.md e docs/PLAN_OPERATIONS_MVP.md secção 3).

Quantidades usam `Numeric`, nunca `Float` (pedido explícito do MVP de
Operações — antes desta fase, só os valores monetários seguiam esta regra,
ver D-018). `QUANTITY` guarda 3 casas decimais para cobrir unidades como
metros/quilómetros de cabo sem perder precisão.
"""
from __future__ import annotations

import datetime as dt
import uuid
from decimal import Decimal

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db import GUID, Base
from app.models.base import TimestampMixin, UUIDPk
from app.models.constraints import vocabulary_check
from app.models.cost import MONEY

# 14 dígitos, 3 casas decimais — cobre quantidades fracionárias (ex. km de
# cabo) sem o erro de arredondamento binário de `float`.
QUANTITY = Numeric(14, 3)

# Preço unitário de material: 4 casas decimais (ver MaterialRequestItem.unit_price).
UNIT_PRICE = Numeric(14, 4)

# Proprietário do inventário — o catálogo de artigos continua partilhado.
INVENTORY_OWNER_SOLCOR = "solcor"
INVENTORY_OWNER_VERDE_MILENAR = "verde_milenar"
INVENTORY_OWNERS: frozenset[str] = frozenset(
    {INVENTORY_OWNER_SOLCOR, INVENTORY_OWNER_VERDE_MILENAR}
)

INVENTORY_CATEGORY_NAME_MAX_LENGTH = 64
INVENTORY_CATEGORY_KEY_MAX_LENGTH = 256

# Categorias de origem do catálogo. Semeiam a tabela `inventory_categories`
# (migração) e fixam a ordem de apresentação; o vocabulário em uso é a união
# destas com as categorias criadas pelos utilizadores. `inventory_items.category`
# continua nullable e sem CHECK de vocabulário na BD: a validação é do serviço.
INVENTORY_CATEGORIES: tuple[str, ...] = (
    "Painéis",
    "Inversores",
    "Baterias",
    "Estruturas",
    "Cabos DC",
    "Cabos AC",
    "Proteções/Quadros",
    "Conectores",
    "Monitorização/Comunicação",
    "Consumíveis",
    "Outros",
)



class InventoryCategory(Base):
    """Categoria do catálogo, independente de artigos e movimentos.

    O nome é a chave natural do registo. ``normalized_key`` impede variantes
    que só diferem em maiúsculas, acentos ou pontuação sem introduzir IDs
    artificiais no catálogo.
    """

    __tablename__ = "inventory_categories"
    __table_args__ = (
        CheckConstraint("length(trim(name)) > 0", name="ck_inventory_categories_name_nonempty"),
        CheckConstraint("length(normalized_key) > 0", name="ck_inventory_categories_key_nonempty"),
        UniqueConstraint("normalized_key", name="uq_inventory_categories_normalized_key"),
    )

    name: Mapped[str] = mapped_column(String(INVENTORY_CATEGORY_NAME_MAX_LENGTH), primary_key=True)
    normalized_key: Mapped[str] = mapped_column(String(INVENTORY_CATEGORY_KEY_MAX_LENGTH), nullable=False)
    parent_name: Mapped[str | None] = mapped_column(
        String(INVENTORY_CATEGORY_NAME_MAX_LENGTH),
        ForeignKey(
            "inventory_categories.name",
            ondelete="RESTRICT",
            name="fk_inventory_categories_parent_name_inventory_categories",
        ),
        nullable=True,
    )
    created_by_person_id: Mapped[uuid.UUID | None] = mapped_column(
        GUID(), ForeignKey("people.id"), nullable=True
    )
    created_at: Mapped[dt.datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


# Localização física/lógica de stock (ver InventoryLocation.location_type).
LOCATION_TYPE_CENTRAL = "central"
LOCATION_TYPE_PROJECT = "project"
LOCATION_TYPE_VEHICLE = "vehicle"
LOCATION_TYPE_SUPPLIER = "supplier"
# Escritório — localização fixa para material que não está nem no armazém
# central nem alocado a um projeto/viatura/fornecedor (pedido do responsável,
# backlog F3). Sem singularidade imposta na BD (ao contrário de `central`):
# pode haver mais de um "escritório" se a operação vier a precisar.
LOCATION_TYPE_OFFICE = "office"
LOCATION_TYPES: frozenset[str] = frozenset(
    {
        LOCATION_TYPE_CENTRAL,
        LOCATION_TYPE_PROJECT,
        LOCATION_TYPE_VEHICLE,
        LOCATION_TYPE_SUPPLIER,
        LOCATION_TYPE_OFFICE,
    }
)

# Código estável da localização central semeada por app/migration/seed_dev.py
# — nunca usado para decidir lógica de negócio por comparação de nome/texto,
# só para o seed encontrar o registo que ele próprio cria (idempotência).
CENTRAL_LOCATION_CODE = "IDEALMINDE"

# Tipos de movimento — ver app/services/inventory.py para a semântica exata
# de cada um (o que afeta stock físico vs. reservado vs. disponível).
MOVEMENT_ENTRADA = "entrada"
MOVEMENT_SAIDA = "saida"
MOVEMENT_RESERVA = "reserva"
MOVEMENT_LIBERTA_RESERVA = "liberta_reserva"
MOVEMENT_CONSUMO = "consumo"
MOVEMENT_DEVOLUCAO = "devolucao"
MOVEMENT_AJUSTE = "ajuste"
MOVEMENT_TRANSITO_ENTRADA = "transito_entrada"
MOVEMENT_TRANSITO_SAIDA = "transito_saida"
# Localização física do material numa instalação (D-064). Nenhum dos dois
# altera o stock físico central nem a reserva — só o saldo "no local" (ver
# app/services/inventory.py:on_site_for_project).
MOVEMENT_ENTREGA = "entrega"
MOVEMENT_RECOLHA = "recolha"

MOVEMENT_TYPES: frozenset[str] = frozenset(
    {
        MOVEMENT_ENTRADA,
        MOVEMENT_SAIDA,
        MOVEMENT_RESERVA,
        MOVEMENT_LIBERTA_RESERVA,
        MOVEMENT_CONSUMO,
        MOVEMENT_DEVOLUCAO,
        MOVEMENT_AJUSTE,
        MOVEMENT_TRANSITO_ENTRADA,
        MOVEMENT_TRANSITO_SAIDA,
        MOVEMENT_ENTREGA,
        MOVEMENT_RECOLHA,
    }
)


# Tipos de documento da ficha técnica de um artigo (ordem de apresentação).
INVENTORY_DOCUMENT_KINDS: tuple[str, ...] = ("datasheet", "manual", "guia", "outro")

# Estados de um pedido de material (D-067). `enviado_financeiro` e `pago`
# existem no vocabulário mas ainda não têm transição (ver
# app/services/material_requests.py).
MATERIAL_REQUEST_STATUS_RASCUNHO = "rascunho"
MATERIAL_REQUEST_STATUS_PEDIDO_ENVIADO = "pedido_enviado"
MATERIAL_REQUEST_STATUS_ORCAMENTO_RECEBIDO = "orcamento_recebido"
MATERIAL_REQUEST_STATUS_APROVADO = "aprovado"
MATERIAL_REQUEST_STATUS_ADJUDICADO = "adjudicado"
MATERIAL_REQUEST_STATUS_ENVIADO_FINANCEIRO = "enviado_financeiro"
MATERIAL_REQUEST_STATUS_PAGO = "pago"
MATERIAL_REQUEST_STATUS_CANCELADO = "cancelado"
MATERIAL_REQUEST_STATUSES: tuple[str, ...] = (
    MATERIAL_REQUEST_STATUS_RASCUNHO,
    MATERIAL_REQUEST_STATUS_PEDIDO_ENVIADO,
    MATERIAL_REQUEST_STATUS_ORCAMENTO_RECEBIDO,
    MATERIAL_REQUEST_STATUS_APROVADO,
    MATERIAL_REQUEST_STATUS_ADJUDICADO,
    MATERIAL_REQUEST_STATUS_ENVIADO_FINANCEIRO,
    MATERIAL_REQUEST_STATUS_PAGO,
    MATERIAL_REQUEST_STATUS_CANCELADO,
)


class InventoryLocation(UUIDPk, TimestampMixin, Base):
    __tablename__ = "inventory_locations"

    __table_args__ = (
        vocabulary_check("location_type", LOCATION_TYPES, name="ck_inventory_locations_location_type"),
        vocabulary_check("owner", INVENTORY_OWNERS, name="ck_inventory_locations_owner"),
        # Partial unique indexes are supported by both PostgreSQL and SQLite.
        # The Alembic migration creates the same invariant for existing DBs.
        Index(
            "uq_inventory_locations_one_active_central_per_owner",
            "owner",
            unique=True,
            sqlite_where=text("location_type = 'central' AND is_active = 1"),
            postgresql_where=text("location_type = 'central' AND is_active"),
        ),
    )

    code: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    name: Mapped[str] = mapped_column(String(256), nullable=False)
    location_type: Mapped[str] = mapped_column(String(32), nullable=False)
    owner: Mapped[str] = mapped_column(
        String(32), default=INVENTORY_OWNER_SOLCOR, server_default=INVENTORY_OWNER_SOLCOR, nullable=False
    )
    project_id: Mapped[uuid.UUID | None] = mapped_column(GUID(), ForeignKey("projects.id"), nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)


class InventoryItem(UUIDPk, TimestampMixin, Base):
    __tablename__ = "inventory_items"
    __table_args__ = (CheckConstraint("min_stock >= 0", name="ck_inventory_items_min_stock_non_negative"),)

    sku: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    name: Mapped[str] = mapped_column(String(256), nullable=False)
    unit: Mapped[str] = mapped_column(String(16), default="un")
    # Texto sem CHECK/FK na BD: o vocabulário é aberto (tabela
    # `inventory_categories` + categorias de origem) e validado no serviço, para
    # não rejeitar nem reescrever categorias legadas já gravadas.
    category: Mapped[str | None] = mapped_column(String(INVENTORY_CATEGORY_NAME_MAX_LENGTH), nullable=True)
    manufacturer: Mapped[str | None] = mapped_column(String(128), nullable=True)
    model: Mapped[str | None] = mapped_column(String(128), nullable=True)
    subcategory: Mapped[str | None] = mapped_column(String(100), nullable=True)
    power_w: Mapped[Decimal | None] = mapped_column(Numeric(14, 3), nullable=True)
    cross_section_mm2: Mapped[Decimal | None] = mapped_column(Numeric(10, 3), nullable=True)
    photo_storage_name: Mapped[str | None] = mapped_column(String(64), nullable=True)
    photo_content_type: Mapped[str | None] = mapped_column(String(32), nullable=True)
    min_stock: Mapped[Decimal] = mapped_column(QUANTITY, default=0)
    preferred_supplier_id: Mapped[uuid.UUID | None] = mapped_column(
        GUID(), ForeignKey("suppliers.id"), nullable=True
    )
    lead_time_days: Mapped[int | None] = mapped_column(Integer, nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)


class InventoryItemDocument(UUIDPk, Base):
    """Ficheiro associado à ficha técnica de um artigo; remoção lógica."""

    __tablename__ = "inventory_item_documents"
    __table_args__ = (
        vocabulary_check("kind", INVENTORY_DOCUMENT_KINDS, name="ck_inventory_item_document_kind"),
        Index("ix_inventory_item_documents_item_active", "item_id", "deleted_at", "created_at"),
    )

    item_id: Mapped[uuid.UUID] = mapped_column(GUID(), ForeignKey("inventory_items.id"), nullable=False)
    kind: Mapped[str] = mapped_column(String(16), nullable=False)
    title: Mapped[str] = mapped_column(String(256), nullable=False)
    filename: Mapped[str] = mapped_column(String(512), nullable=False)
    stored_name: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    content_type: Mapped[str] = mapped_column(String(32), nullable=False)
    size: Mapped[int] = mapped_column(Integer, nullable=False)
    created_by_person_id: Mapped[uuid.UUID | None] = mapped_column(
        GUID(), ForeignKey("people.id"), nullable=True
    )
    created_at: Mapped[dt.datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: dt.datetime.now(dt.timezone.utc), nullable=False
    )
    deleted_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class InventoryCategoryImage(Base):
    """Imagem de catálogo opcional, indexada pela categoria canónica."""

    __tablename__ = "inventory_category_images"

    category: Mapped[str] = mapped_column(String(64), primary_key=True)
    stored_name: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    content_type: Mapped[str] = mapped_column(String(32), nullable=False)
    updated_by_person_id: Mapped[uuid.UUID | None] = mapped_column(
        GUID(), ForeignKey("people.id"), nullable=True
    )
    updated_at: Mapped[dt.datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: dt.datetime.now(dt.timezone.utc), nullable=False
    )


class InventoryCatalogHistory(UUIDPk, Base):
    """Histórico append-only das alterações ao catálogo de inventário."""

    __tablename__ = "inventory_catalog_history"

    entity_type: Mapped[str] = mapped_column(String(16), nullable=False)  # item | location
    entity_id: Mapped[uuid.UUID] = mapped_column(GUID(), nullable=False)
    action: Mapped[str] = mapped_column(String(16), nullable=False)  # create | edit | deactivate | delete
    changes_json: Mapped[str] = mapped_column(Text, default="{}", nullable=False)
    changed_by_person_id: Mapped[uuid.UUID | None] = mapped_column(
        GUID(), ForeignKey("people.id"), nullable=True
    )
    changed_at: Mapped[dt.datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: dt.datetime.now(dt.timezone.utc), nullable=False
    )


class InventoryMovement(UUIDPk, TimestampMixin, Base):
    __tablename__ = "inventory_movements"

    item_id: Mapped[uuid.UUID] = mapped_column(GUID(), ForeignKey("inventory_items.id"), nullable=False)
    movement_type: Mapped[str] = mapped_column(String(32), nullable=False)
    quantity: Mapped[Decimal] = mapped_column(QUANTITY, nullable=False)
    project_id: Mapped[uuid.UUID | None] = mapped_column(GUID(), ForeignKey("projects.id"), nullable=True)
    # Localização afetada (para reserva/consumo/devolução, a localização de
    # origem central quando o movimento não tem outra); destino usado só
    # para trânsito entre localizações. Nenhuma das duas é exigida por
    # todos os tipos de movimento — ver app/services/inventory.py.
    location_id: Mapped[uuid.UUID | None] = mapped_column(
        GUID(), ForeignKey("inventory_locations.id"), nullable=True
    )
    destination_location_id: Mapped[uuid.UUID | None] = mapped_column(
        GUID(), ForeignKey("inventory_locations.id"), nullable=True
    )
    unit_cost: Mapped[Decimal | None] = mapped_column(MONEY, nullable=True)
    # Só em `consumo`: quanto do consumo foi abatido ao material que estava no
    # local (D-064). Guardado no próprio movimento — e não recalculado por
    # ordem cronológica — porque `created_at` tem resolução de 1 segundo em
    # SQLite e o saldo "no local" tem de ser independente da ordem. NULL nos
    # movimentos anteriores a esta coluna (tratado como 0).
    from_site_quantity: Mapped[Decimal | None] = mapped_column(QUANTITY, nullable=True)
    reference: Mapped[str] = mapped_column(String(256), default="")
    # Presente só quando o chamador pede idempotência explícita (ex. um
    # pedido HTTP repetido pela UI por falha de rede) — repetir a mesma
    # chave devolve o movimento já criado em vez de duplicar (ver
    # app/services/inventory.py).
    idempotency_key: Mapped[str | None] = mapped_column(String(128), nullable=True)
    idempotency_fingerprint: Mapped[str | None] = mapped_column(String(length=64), nullable=True)
    # A reversão é uma nova linha compensatória ligada ao movimento original.
    # O original permanece imutável e a unicidade limita a uma compensação.
    reversal_of_movement_id: Mapped[uuid.UUID | None] = mapped_column(
        GUID(), ForeignKey("inventory_movements.id"), nullable=True
    )
    created_by_person_id: Mapped[uuid.UUID | None] = mapped_column(
        GUID(), ForeignKey("people.id"), nullable=True
    )

    __table_args__ = (
        UniqueConstraint("idempotency_key", name="uq_inventory_movement_idempotency_key"),
        UniqueConstraint("reversal_of_movement_id", name="uq_inventory_movement_one_reversal"),
        vocabulary_check("movement_type", MOVEMENT_TYPES, name="ck_inventory_movements_movement_type"),
        # Sinal da quantidade (o stock é derivado por somas, por isso um sinal
        # errado corrompe saldos): o tipo de movimento determina o sinal e
        # `ajuste` é o único com sinal livre (delta ±). Uma linha de anulação
        # (`reversal_of_movement_id`) é sempre a compensação, ou seja, o
        # simétrico de um movimento original positivo. Zero nunca é válido.
        CheckConstraint(
            "quantity <> 0 AND ("
            "movement_type = 'ajuste' "
            "OR (reversal_of_movement_id IS NULL AND quantity > 0) "
            "OR (reversal_of_movement_id IS NOT NULL AND quantity < 0))",
            name="ck_inventory_movements_quantity_sign",
        ),
    )


class ProjectMaterialRequirement(UUIDPk, TimestampMixin, Base):
    """Necessidade de material de um projeto — comparado contra
    reservado/consumido para calcular "em falta" (ver
    app/services/inventory.py:material_requirement_status)."""

    __tablename__ = "project_material_requirements"
    __table_args__ = (
        UniqueConstraint("project_id", "item_id", name="uq_project_material_requirement"),
        CheckConstraint("quantity_required > 0", name="ck_project_material_requirements_quantity_positive"),
    )

    project_id: Mapped[uuid.UUID] = mapped_column(GUID(), ForeignKey("projects.id"), nullable=False)
    item_id: Mapped[uuid.UUID] = mapped_column(GUID(), ForeignKey("inventory_items.id"), nullable=False)
    quantity_required: Mapped[Decimal] = mapped_column(QUANTITY, nullable=False)
    notes: Mapped[str] = mapped_column(Text, default="")
    source: Mapped[str] = mapped_column(String(32), default="ui")
    created_by_person_id: Mapped[uuid.UUID | None] = mapped_column(
        GUID(), ForeignKey("people.id"), nullable=True
    )


class MaterialRequest(UUIDPk, TimestampMixin, Base):
    __tablename__ = "material_requests"
    __table_args__ = (
        vocabulary_check("status", MATERIAL_REQUEST_STATUSES, name="ck_material_requests_status"),
    )

    project_id: Mapped[uuid.UUID] = mapped_column(GUID(), ForeignKey("projects.id"), nullable=False)
    supplier_id: Mapped[uuid.UUID | None] = mapped_column(GUID(), ForeignKey("suppliers.id"), nullable=True)
    # Vocabulário: MATERIAL_REQUEST_STATUSES.
    status: Mapped[str] = mapped_column(String(32), default=MATERIAL_REQUEST_STATUS_RASCUNHO, nullable=False)
    created_by_person_id: Mapped[uuid.UUID | None] = mapped_column(
        GUID(), ForeignKey("people.id"), nullable=True
    )
    approved_by_person_id: Mapped[uuid.UUID | None] = mapped_column(
        GUID(), ForeignKey("people.id"), nullable=True
    )
    notes: Mapped[str] = mapped_column(Text, default="")

    items: Mapped[list[MaterialRequestItem]] = relationship(back_populates="request")


class MaterialRequestItem(UUIDPk, TimestampMixin, Base):
    __tablename__ = "material_request_items"
    __table_args__ = (CheckConstraint("quantity > 0", name="ck_material_request_items_quantity_positive"),)

    request_id: Mapped[uuid.UUID] = mapped_column(
        GUID(), ForeignKey("material_requests.id"), nullable=False
    )
    # Ordem das linhas tal como foram introduzidas (D-067). Não se pode ordenar
    # por `created_at`: tem resolução de 1 s em SQLite e as linhas de um mesmo
    # pedido são criadas todas no mesmo segundo.
    position: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    item_id: Mapped[uuid.UUID | None] = mapped_column(GUID(), ForeignKey("inventory_items.id"), nullable=True)
    description: Mapped[str] = mapped_column(String(512), default="")
    quantity: Mapped[Decimal] = mapped_column(QUANTITY, nullable=False)
    # Monetário — Numeric, nunca Float. Preço UNITÁRIO com 4 casas (`UNIT_PRICE`,
    # não `MONEY`): materiais custam frequentemente frações de cêntimo (ex.
    # 0.325 €/m de cabo) e `Numeric(12, 2)` arredondaria o preço em silêncio,
    # alterando o total. Os TOTAIS continuam a 2 casas (D-018).
    unit_price: Mapped[Decimal | None] = mapped_column(UNIT_PRICE, nullable=True)

    request: Mapped[MaterialRequest] = relationship(back_populates="items")


class MaterialRequestHistory(UUIDPk, Base):
    """Auditoria append-only das transições de um pedido de material (D-067) —
    mesmo padrão de `ProjectHistory`/`TaskHistory`: sem `updated_at`, nunca
    editada nem apagada. Guarda quem fez cada passo (enviar, orçamento,
    aprovar, adjudicar, cancelar). `changed_at` é escrito em Python (resolução
    de microssegundos), não por `server_default`, para a ordem ser exata."""

    __tablename__ = "material_request_history"
    __table_args__ = (
        vocabulary_check("from_status", MATERIAL_REQUEST_STATUSES, name="ck_material_request_history_from_status", nullable=True),
        vocabulary_check("to_status", MATERIAL_REQUEST_STATUSES, name="ck_material_request_history_to_status"),
    )

    request_id: Mapped[uuid.UUID] = mapped_column(GUID(), ForeignKey("material_requests.id"), nullable=False)
    action: Mapped[str] = mapped_column(String(32), nullable=False)  # create|send|record_quote|approve|adjudicate|cancel
    from_status: Mapped[str | None] = mapped_column(String(32), nullable=True)
    to_status: Mapped[str] = mapped_column(String(32), nullable=False)
    changed_by_person_id: Mapped[uuid.UUID | None] = mapped_column(
        GUID(), ForeignKey("people.id"), nullable=True
    )
    note: Mapped[str] = mapped_column(Text, default="")
    changed_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), nullable=False)
