"""Assistente Claude: estado e conversa (ver app/services/assistant.py)."""
from __future__ import annotations

import uuid
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.config import Settings, get_settings
from app.db import get_db
from app.security.guards import require_permission
from app.security.perm import Perm
from app.security.permissions import AuthContext
from app.services import assistant

router = APIRouter(prefix="/api/assistant", tags=["assistant"])
_FORBIDDEN = "Sem permissão para usar o assistente."


class ChatMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(max_length=20_000)


class ChatRequest(BaseModel):
    messages: list[ChatMessage] = Field(min_length=1, max_length=60)
    project_id: uuid.UUID | None = None


class ChatTool(BaseModel):
    name: str
    label: str


class ChatResponse(BaseModel):
    reply: str
    tools: list[ChatTool]
    stop_reason: str | None


class AssistantStatus(BaseModel):
    enabled: bool
    model: str
    reason: str | None


@router.get("/status", response_model=AssistantStatus)
def get_assistant_status(
    ctx: AuthContext = Depends(require_permission(Perm.AI_USE_TOOLS, detail=_FORBIDDEN)),
    settings: Settings = Depends(get_settings),
) -> dict[str, object]:
    return assistant.assistant_status(settings)


@router.post("/chat", response_model=ChatResponse)
def post_assistant_chat(
    body: ChatRequest,
    db: Session = Depends(get_db),
    ctx: AuthContext = Depends(require_permission(Perm.AI_USE_TOOLS, detail=_FORBIDDEN)),
    settings: Settings = Depends(get_settings),
) -> ChatResponse:
    try:
        result = assistant.run_chat_turn(
            db, ctx, settings, [m.model_dump() for m in body.messages], project_id=body.project_id
        )
    except assistant.AssistantUnavailableError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from None
    except assistant.AssistantRateLimitError as exc:
        raise HTTPException(status_code=429, detail=str(exc)) from None
    except assistant.AssistantInputError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None
    except assistant.AssistantUpstreamError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from None
    seen: list[str] = []
    for name in result.tools:
        if name not in seen:
            seen.append(name)
    return ChatResponse(
        reply=result.reply,
        tools=[ChatTool(name=n, label=assistant.TOOL_LABELS.get(n, n)) for n in seen],
        stop_reason=result.stop_reason,
    )
