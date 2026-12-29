"""One turn of Val's conversation: the streaming tool-use loop on Claude, as NDJSON events.

Used by the web chat (POST /chat) and by the texting bridge (channels/sms_bridge.py).
"""
import asyncio
import json
import logging
from typing import Any, AsyncIterator, Literal

import anthropic
from fastapi import Request
from pydantic import BaseModel, Field

from app.agent import shop
from app.agent.prompt import CHAT_OPENED, PHONE_PREFIX, REFUSAL_TEXT, VOICE_PREFIX, system_prompt
from app.agent.tools import TOOLS, run_tool
from app.core import config
from app.store import accounts

log = logging.getLogger("val")

client = anthropic.AsyncAnthropic(api_key=config.API_KEY) if config.API_KEY else None

VOICE_NUDGE = (
    "(Spoken reply: when you recommend, put what you'll say in show_products' spoken field and call "
    "suggest_replies in the same reply.)"
)
# Tools that only put something on screen; their results need no reply from her.
DISPLAY_ONLY = {"show_products", "suggest_replies"}
FALLBACK = {"betas": ["server-side-fallback-2026-07-01"], "fallbacks": "default"}


class CartLine(BaseModel):
    id: str
    qty: int = Field(ge=1, le=50)


class ChatRequest(BaseModel):
    history: list[dict[str, Any]] = Field(default_factory=list, max_length=300)
    message: str | None = Field(default=None, max_length=2000)
    action: Literal["start"] | None = None
    channel: Literal["chat", "voice", "phone"] = "chat"
    cart: list[CartLine] = Field(default_factory=list)
    # Who is shopping. Guests can browse, chat and fill a cart; only members check out, and only
    # members can have Val place an order for them.
    account: Literal["guest", "member"] = "guest"
    # Their account id. The web chat fills both in from the sign-in (api/chat.py); a text, from its number.
    member_id: str | None = Field(default=None, max_length=40)
    # A guest's cart id (store/guests.py), so a call they ask for is tied to their cart.
    guest: str | None = Field(default=None, max_length=40)


def caller(request: Any) -> dict[str, str]:
    """Who is asking, as the shop passed it on (a text thread has no headers)."""
    h = getattr(request, "headers", {})
    return {"visitor": h.get("x-club-visitor", ""), "origin": h.get("x-club-origin", "")}


def line(event: dict) -> str:
    return json.dumps(event, ensure_ascii=False) + "\n"


async def run_turn(req: ChatRequest, request: Request) -> AsyncIterator[str]:
    if req.action == "start":
        user_text = CHAT_OPENED
    elif req.channel == "phone":
        user_text = f"{PHONE_PREFIX} {(req.message or '').strip()}"
    elif req.channel == "voice":
        user_text = f"{VOICE_PREFIX} {(req.message or '').strip()}"
    else:
        user_text = (req.message or "").strip()
    me = await asyncio.to_thread(accounts.get, req.member_id) if req.account == "member" else None
    who = f"member, {me['first']}" if me else "guest"
    user_text = f"[account: {who}] {user_text}"
    user_msg = {"role": "user", "content": user_text}
    cart: list[shop.Line] = [{"id": l.id, "qty": l.qty} for l in req.cart if l.id in shop.BY_ID]
    produced: list[dict] = [user_msg]  # everything new this turn; the app appends it to its history verbatim
    pending: list[dict] = []

    def emit(e: dict) -> None:
        pending.append(e)

    try:
        json_retries = 0
        step = 0
        while step < config.MAX_STEPS:
            if await request.is_disconnected():
                return
            yield line({"t": "turn"})
            try:
                async with client.beta.messages.stream(
                    model=config.MODEL,
                    max_tokens=16000,
                    system=system_prompt(),
                    tools=TOOLS,
                    messages=[*req.history, *produced],
                    output_config={"effort": config.VOICE_EFFORT if req.channel == "voice" else config.EFFORT},
                    cache_control={"type": "ephemeral"},
                    **FALLBACK,
                ) as stream:
                    async for event in stream:
                        if event.type == "text":
                            yield line({"t": "text", "d": event.text})
                        elif event.type == "content_block_stop" and getattr(event.content_block, "type", "") == "text":
                            # Her words are complete for now (a tool call may follow): the page can say the
                            # last sentence at once instead of waiting for more text.
                            yield line({"t": "say"})
                    message = await stream.get_final_message()
                json_retries = 0
            except ValueError:
                # Eager input streaming: a tool input the SDK could not parse at all. Re-issue the step (bounded).
                json_retries += 1
                if json_retries > 2:
                    raise
                continue
            step += 1

            if message.stop_reason == "refusal":
                yield line({"t": "text", "d": REFUSAL_TEXT})
                break

            tool_uses = [b for b in message.content if b.type == "tool_use"]
            if message.stop_reason == "max_tokens" and tool_uses:
                raise RuntimeError("tool input truncated at max_tokens")

            # Keep the assistant turn exactly as returned, thinking blocks included.
            produced.append({"role": "assistant", "content": [b.to_dict(mode="json") for b in message.content]})
            if message.stop_reason != "tool_use" or not tool_uses:
                break

            # What she says about the cards she's showing (show_products' spoken field, used when
            # speaking): out first, as her words, so it's said as the cards appear.
            said = " ".join(
                str(tu.input.get("spoken") or "").strip() for tu in tool_uses if tu.name == "show_products" and isinstance(tu.input, dict)
            ).strip()
            if said:
                yield line({"t": "turn"})
                yield line({"t": "text", "d": said})
                yield line({"t": "say"})

            results = []
            for tu in tool_uses:
                out = await asyncio.to_thread(
                    run_tool, tu.name, tu.input, cart, emit, member=bool(me), phone=req.channel == "phone", member_id=req.member_id,
                               guest=req.guest, **caller(request))
                results.append({"type": "tool_result", "tool_use_id": tu.id, "content": out.content, **({"is_error": True} if out.is_error else {})})
                for e in pending:
                    yield line(e)
                pending.clear()
            # All results for one assistant turn go back in a single user message.
            if req.channel == "voice" and not any(tu.name in DISPLAY_ONLY for tu in tool_uses):
                # Spoken replies: a nudge right after the lookup, so her answer and the cards come in one
                # step instead of two (each step is silence the member hears).
                results.append({"type": "text", "text": VOICE_NUDGE})
            produced.append({"role": "user", "content": results})

            # Setting the reply chips is the last act of a turn: once Val has spoken, stop here
            # (the tool results stay in the transcript, so the next turn continues cleanly).
            spoke = any(
                b.get("type") == "text" and b.get("text", "").strip()
                for m in produced if m["role"] == "assistant" for b in m["content"]
            )
            if spoke and all(tu.name == "suggest_replies" for tu in tool_uses):
                break
            # Said her answer and showed the cards in one go (how she replies when speaking): nothing is
            # left to say, so skip another round trip to the model. Not if a card failed to show.
            spoke_now = bool(said) or any(b.type == "text" and b.text.strip() for b in message.content)
            if (
                req.channel == "voice"
                and spoke_now
                and any(tu.name == "show_products" for tu in tool_uses)
                and all(tu.name in DISPLAY_ONLY for tu in tool_uses)
                and not any(r.get("is_error") for r in results)
            ):
                break

        yield line({"t": "done", "messages": produced})
    except anthropic.AuthenticationError:
        yield line({"t": "error", "message": "The concierge isn't connected: the API key was rejected."})
    except anthropic.RateLimitError:
        yield line({"t": "error", "message": "The concierge is busy right now. Try again in a moment."})
    except anthropic.APIConnectionError:
        yield line({"t": "error", "message": "The concierge couldn't reach the model. Check the connection and try again."})
    except anthropic.APIStatusError as e:
        log.error("anthropic api error %s: %s", e.status_code, e.message)
        yield line({"t": "error", "message": "Sorry, I lost my train of thought. Try that again?"})
    except Exception:
        log.exception("agent turn failed")
        yield line({"t": "error", "message": "Sorry, something went wrong on my side. Try that again?"})
