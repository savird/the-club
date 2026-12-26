"""Val's web chat (POST /chat, proxied by the shop's /api/val) and the health check."""
from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse, StreamingResponse

from app.agent.turn import ChatRequest, client, run_turn
from app.core import config, member_auth

router = APIRouter()


@router.get("/health")
async def health():
    return {"ok": True, "model": config.MODEL, "connected": client is not None}


@router.post("/chat")
async def chat(req: ChatRequest, request: Request, me: dict | None = Depends(member_auth.maybe)):
    # who is talking comes from their sign-in, never from the page; texting is only for real texts
    req.account, req.member_id = ("member", me["id"]) if me else ("guest", None)
    if req.channel == "phone":
        req.channel = "chat"
    if client is None:
        return JSONResponse({"message": "The concierge has no API key. Set ANTHROPIC_API_KEY (or ANTHROPIC_KEY) in .env."}, status_code=503)
    if not req.action and not (req.message or "").strip():
        return JSONResponse({"message": "Send a message or an action."}, status_code=400)
    return StreamingResponse(
        run_turn(req, request),
        media_type="application/x-ndjson",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )
