"""Val's voice mode (proxied by the shop's /api/val/voice/...).

GET  /voice/mode     which voice method members get: "openai" (GPT live) or "deepgram" (the original)
POST /voice/session  a short-lived OpenAI Realtime secret for the browser (openai method only)
POST /voice/tool     runs one of Val's tools for the live voice and returns its result plus the page
                     events (cards, cart moves, chips, checkout), exactly as the Claude chat streams them
"""
import json
import logging
from typing import Any, Literal

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.agent import realtime, shop
from app.agent.tools import run_tool
from app.agent.turn import CartLine, caller
from app.core import config

log = logging.getLogger("val.voice")
router = APIRouter(prefix="/voice")


class SaidLine(BaseModel):
    from_: Literal["member", "val"] = Field(alias="from")
    text: str = Field(default="", max_length=2000)


class SessionRequest(BaseModel):
    account: Literal["guest", "member"] = "guest"
    member_id: str | None = Field(default=None, max_length=40)
    transcript: list[SaidLine] = Field(default_factory=list, max_length=60)


class ToolRequest(BaseModel):
    name: str = Field(max_length=60)
    arguments: str = Field(default="{}", max_length=20_000)  # JSON, as GPT wrote it
    cart: list[CartLine] = Field(default_factory=list)
    account: Literal["guest", "member"] = "guest"
    member_id: str | None = Field(default=None, max_length=40)
    guest: str | None = Field(default=None, max_length=40)  # a guest's cart id


@router.get("/mode")
def mode():
    return {"mode": config.VOICE_METHOD, "voice": config.REALTIME_VOICE if config.VOICE_METHOD == "openai" else "sienna"}


@router.post("/session")
async def session(req: SessionRequest):
    if not config.OPENAI_API_KEY:
        return JSONResponse({"message": "Live voice isn't set up: OPENAI_API_KEY is missing."}, status_code=503)
    try:
        transcript = [{"from": l.from_, "text": l.text} for l in req.transcript]
        return await realtime.client_secret(req.account, req.member_id, transcript)
    except Exception as e:
        log.error("realtime session: %s", e)
        return JSONResponse({"message": "Val's voice couldn't connect. Try again in a moment."}, status_code=502)


@router.post("/tool")
def tool(req: ToolRequest, request: Request):
    try:
        raw: Any = json.loads(req.arguments or "{}")
    except json.JSONDecodeError:
        return {"output": json.dumps({"INVALID_INPUT": "arguments were not valid JSON"}), "is_error": True, "events": []}
    cart: list[shop.Line] = [{"id": l.id, "qty": l.qty} for l in req.cart if l.id in shop.BY_ID]
    events: list[dict] = []
    out = run_tool(req.name, raw, cart, events.append, member=req.account == "member", phone=False, member_id=req.member_id,
                   guest=req.guest, **caller(request))
    return {"output": out.content, "is_error": out.is_error, "events": events}
