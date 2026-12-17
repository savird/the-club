"""Nora, the concierge agent: a FastAPI service that streams NDJSON events to the shop.

Run:  .venv/bin/uvicorn main:app --port 8100   (from this folder)
The Next.js route /api/nora proxies to POST /chat.
"""
import hmac
import json
import logging
import os
from contextlib import asynccontextmanager
from typing import Any, AsyncIterator, Literal

import anthropic
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, Field

import config
import shop
import call_log
import orders
import cart_store
import sms_bridge
import sendblue_sms
import twilio_sms
import verify

from prompt import CHAT_OPENED, REFUSAL_TEXT, SYSTEM_PROMPT, VOICE_PREFIX, PHONE_PREFIX
from tools import TOOLS, run_tool

log = logging.getLogger("nora")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    # npm run nora-sms sets NORA_SMS_BRIDGE=1: start listening for texts as soon as the service is up.
    if os.getenv("NORA_SMS_BRIDGE") == "1":
        try:
            s = sms_bridge.start(run_turn)
            mode = "DRY RUN (printing, not texting)" if s["dry_run"] else "live"
            who = ", ".join(s["allow"]) or "numbers registered on the website"
            log.warning("Nora is listening for texts from %s [%s]", who, mode)
        except Exception as e:
            log.error("SMS bridge did not start: %s", e)
    yield
    sms_bridge.stop()


app = FastAPI(title="Nora concierge agent", lifespan=lifespan)

# When hosted, only the shop may call Nora: it sends NORA_AGENT_SECRET in x-nora-secret.
# Locally the secret is unset and nothing changes. /health stays open for the host's checks.
AGENT_SECRET = os.getenv("NORA_AGENT_SECRET", "")


@app.middleware("http")
async def require_shop_secret(request: Request, call_next):
    if AGENT_SECRET and request.url.path != "/health":
        if not hmac.compare_digest(request.headers.get("x-nora-secret", ""), AGENT_SECRET):
            return JSONResponse({"message": "Not allowed."}, status_code=401)
    return await call_next(request)
client = anthropic.AsyncAnthropic(api_key=config.API_KEY) if config.API_KEY else None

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
    # members can have Nora place an order for them.
    account: Literal["guest", "member"] = "guest"
    # Which demo member is signed in (members.json); ignored for guests.
    member_id: str | None = Field(default=None, max_length=40)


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
    who = f"member, {shop.member(req.member_id)['first']}" if req.account == "member" else "guest"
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
                    system=SYSTEM_PROMPT,
                    tools=TOOLS,
                    messages=[*req.history, *produced],
                    output_config={"effort": config.VOICE_EFFORT if req.channel == "voice" else config.EFFORT},
                    cache_control={"type": "ephemeral"},
                    **FALLBACK,
                ) as stream:
                    async for event in stream:
                        if event.type == "text":
                            yield line({"t": "text", "d": event.text})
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

            results = []
            for tu in tool_uses:
                out = run_tool(tu.name, tu.input, cart, emit, member=req.account == "member", phone=req.channel == "phone", member_id=req.member_id)
                results.append({"type": "tool_result", "tool_use_id": tu.id, "content": out.content, **({"is_error": True} if out.is_error else {})})
                for e in pending:
                    yield line(e)
                pending.clear()
            # All results for one assistant turn go back in a single user message.
            produced.append({"role": "user", "content": results})

            # Setting the reply chips is the last act of a turn: once Nora has spoken, stop here
            # (the tool results stay in the transcript, so the next turn continues cleanly).
            spoke = any(
                b.get("type") == "text" and b.get("text", "").strip()
                for m in produced if m["role"] == "assistant" for b in m["content"]
            )
            if spoke and all(tu.name == "suggest_replies" for tu in tool_uses):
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


@app.get("/sms/status")
async def sms_status():
    return sms_bridge.status()


@app.post("/sms/start")
async def sms_start():
    if client is None:
        return JSONResponse({"message": "No API key."}, status_code=503)
    try:
        return sms_bridge.start(run_turn)
    except Exception as e:
        return JSONResponse({"message": str(e)}, status_code=400)


@app.post("/sms/stop")
async def sms_stop():
    """Kill switch: Nora stops reading and answering texts immediately."""
    sms_bridge.stop()
    return sms_bridge.status()


@app.post("/sms/reset")
async def sms_reset():
    """Forget every text conversation and cart (between rehearsals)."""
    return sms_bridge.reset()


@app.post("/sms/weekly")
async def sms_weekly():
    """Nora texts this week's picks to the registered member (the weekly routine, on demand)."""
    try:
        return await sms_bridge.send_weekly()
    except Exception as e:
        return JSONResponse({"message": str(e)}, status_code=400)


class SmsRegister(BaseModel):
    phone: str = Field(min_length=7, max_length=30)


@app.post("/sms/register")
async def sms_register(req: SmsRegister):
    """The join flow registers the member's mobile so they can text Nora (no separate login)."""
    try:
        s = sms_bridge.register(req.phone)
        return {"ok": True, "nora_number": s["nora_number"], "texting": s["active"]}
    except ValueError as e:
        return JSONResponse({"message": str(e)}, status_code=400)


@app.get("/sms/info")
async def sms_info():
    """What the website shows: whether texting is live, and Nora's number."""
    s = sms_bridge.status()
    return {"texting": s["active"], "nora_number": s["nora_number"]}


class CartPut(BaseModel):
    lines: list[CartLine] = Field(default_factory=list, max_length=60)


@app.get("/cart")
def cart_get(request: Request, since: int = 0, member: str = ""):
    """A member's shared cart. The site polls this so changes made by text appear right away."""
    origin = request.headers.get("x-club-origin")
    if origin:
        sms_bridge.learn_public_url(origin)
    return cart_store.since(member, since)


@app.put("/cart")
def cart_put(req: CartPut, member: str = ""):
    """The site's own changes (adds, quantity, Nora in the web chat)."""
    v = cart_store.replace(member, [l.model_dump() for l in req.lines], source="web")
    return {"v": v}


class CallNew(BaseModel):
    id: str = Field(default="", max_length=40)
    member: str | None = Field(default=None, max_length=40)
    phone: str = Field(default="", max_length=40)
    via: Literal["button", "nora", "inbound", "callback"] = "button"
    provider: str = Field(default="", max_length=20)
    status: Literal["ringing", "failed"] = "ringing"


class CallUpdate(BaseModel):
    status: Literal["ringing", "connected", "missed", "unanswered", "failed"] | None = None
    resolved: bool | None = None


@app.post("/calls")
def calls_add(req: CallNew):
    """The shop logs a call it placed (or one that came in) for the admin's call queue."""
    member = req.member if req.member in shop.MEMBERS else shop.member_for_phone(req.phone)
    return {"id": call_log.add(member=member, phone=req.phone, via=req.via, provider=req.provider, status=req.status, call_id=req.id)}


@app.patch("/calls/{cid}")
def calls_update(cid: str, req: CallUpdate):
    """The phone service reports how a call went."""
    c = call_log.update(cid, status=req.status, resolved=req.resolved)
    return c or JSONResponse({"message": "No such call."}, status_code=404)


class OrderNew(BaseModel):
    id: str = Field(default="", max_length=20)
    member: str | None = Field(default=None, max_length=40)
    day: str = Field(default="Today", max_length=20)
    slot: str = Field(default="", max_length=40)
    address_label: str = Field(default="", max_length=40)
    address_line: str = Field(default="", max_length=200)
    lines: list[CartLine] = Field(default_factory=list, max_length=60)
    total: float = Field(default=0, ge=0, le=100000)


@app.post("/orders")
def orders_add(req: OrderNew):
    """The website saves an order when a member places it, so the team can deliver it."""
    o = orders.add({**req.model_dump(), "lines": [l.model_dump() for l in req.lines], "source": "web"})
    return {"id": o["id"]}


@app.get("/orders/{oid}")
def orders_get(oid: str):
    """A member's tracking page follows its order's delivery status."""
    o = orders.get(oid)
    if not o:
        return JSONResponse({"message": "No such order."}, status_code=404)
    return {k: o[k] for k in ("id", "status", "driver", "day", "slot", "address_label", "updated", "history")}


class OrderNotify(BaseModel):
    status: Literal["packed", "out", "delivered", "canceled"]


@app.post("/orders/{oid}/notify")
async def orders_notify(oid: str, req: OrderNotify):
    """The admin moved a delivery along: Nora texts the member about it."""
    o = orders.get(oid)
    if not o:
        return JSONResponse({"message": "No such order."}, status_code=404)
    return await sms_bridge.notify_order(o, req.status)


class AdminCheckout(BaseModel):
    member: str = Field(max_length=40)
    day: str = Field(default="Today", max_length=20)
    slot: str = Field(default="", max_length=40)
    address: str = Field(default="home", max_length=20)
    notify: bool = True


@app.post("/orders/checkout")
async def orders_checkout(req: AdminCheckout):
    """The Club team checks out a member's cart for them from the admin."""
    try:
        return await sms_bridge.admin_checkout(req.member, req.day, req.slot, req.address, req.notify)
    except ValueError as ex:
        return JSONResponse({"message": str(ex)}, status_code=400)


class SmsInject(BaseModel):
    handle: str = Field(min_length=3, max_length=100)
    text: str = Field(min_length=1, max_length=2000)


@app.post("/sms/inject")
async def sms_inject(req: SmsInject):
    """Dry run only (NORA_SMS_DRY_RUN=1): pretend an allowed number texted Nora."""
    try:
        sms_bridge.inject(req.handle, req.text)
        return {"ok": True}
    except Exception as e:
        return JSONResponse({"message": str(e)}, status_code=400)


EMPTY_TWIML = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>'


@app.post("/sms/twilio")
async def sms_twilio(request: Request):
    """Twilio's webhook for incoming texts (NORA_SMS_PROVIDER=twilio), passed on by the shop.
    The shop sends the address Twilio called in x-club-origin; the signature proves it was Twilio."""
    from urllib.parse import parse_qsl

    params = dict(parse_qsl((await request.body()).decode(), keep_blank_values=True))
    url = request.headers.get("x-club-origin", "").rstrip("/") + twilio_sms.WEBHOOK_PATH
    if not twilio_sms.signature_ok(url, params, request.headers.get("x-twilio-signature", "")):
        log.warning("rejected a Twilio webhook with a bad signature (url %s)", url)
        return JSONResponse({"message": "Bad signature."}, status_code=403)
    sms_bridge.learn_public_url(request.headers.get("x-club-origin", ""))
    sms_bridge.receive_webhook("twilio", params.get("From", ""), params.get("Body", ""))
    return Response(EMPTY_TWIML, media_type="text/xml")  # Nora replies separately, bubble by bubble


@app.post("/sms/sendblue")
async def sms_sendblue(request: Request, key: str = ""):
    """Sendblue's webhook for incoming messages (NORA_SMS_PROVIDER=sendblue), passed on by the shop.
    The ?key= in the URL we registered proves it was Sendblue."""
    if not sendblue_sms.key_ok(key):
        log.warning("rejected a Sendblue webhook with a bad key")
        return JSONResponse({"message": "Bad key."}, status_code=403)
    try:
        m = json.loads(await request.body() or b"{}")
    except ValueError:
        return JSONResponse({"message": "Bad body."}, status_code=400)
    # only one-to-one messages people send to Nora (not her own outbound echoes, not group chats)
    if not m.get("is_outbound") and not m.get("group_id"):
        sms_bridge.learn_public_url(request.headers.get("x-club-origin", ""))
        handle, text, mid = m.get("from_number") or m.get("number") or "", m.get("content") or "", m.get("message_handle") or ""
        if sms_bridge.HOSTED:
            # the shop already told Sendblue "got it"; answer here, inside this request
            await sms_bridge.handle_incoming(run_turn, handle, text, mid)
        else:
            sms_bridge.receive_webhook("sendblue", handle, text, mid)
    return {"ok": True}


@app.post("/sms/poll")
async def sms_poll(request: Request):
    """Hosted: every 15 minutes, answer recent texts Sendblue never delivered to the webhook."""
    if not sms_bridge.HOSTED:
        return {"ok": True, "answered": 0, "note": "only used when hosted"}
    sms_bridge.learn_public_url(request.headers.get("x-club-origin", ""))
    return {"ok": True, "answered": await sms_bridge.catch_up(run_turn)}


class VerifyRequest(BaseModel):
    kind: Literal["id", "medical"]
    image: str = Field(min_length=32, max_length=9_000_000)  # data: URL of the front of the card
    name: str = Field(min_length=1, max_length=120)  # the name the member entered (or the name read from their ID)
    dob: str = Field(default="", max_length=10)  # YYYY-MM-DD the member entered (ID only)


@app.post("/verify")
async def verify_document(req: VerifyRequest):
    """Read an ID or medical card photo and check it against what the member entered. Nothing is stored."""
    if client is None:
        return JSONResponse({"message": "No API key."}, status_code=503)
    try:
        read = await verify.read_document(client, req.image, req.kind)
    except ValueError as e:
        return JSONResponse({"message": str(e)}, status_code=400)
    except Exception:
        log.exception("document read failed")
        return JSONResponse({"message": "The card couldn't be read right now. Try again."}, status_code=502)
    return verify.check_id(read, req.name, req.dob) if req.kind == "id" else verify.check_medical(read, req.name)


# The shop's data. The backend owns these files (data/); the website fetches them from here instead
# of bundling its own copy. GET /data is everything the website needs in one round trip.
SHOP_DATA = {name: config.load(f"{name}.json") for name in ("catalog", "bundles", "member", "members", "persona", "settings", "limits", "compliance")}


@app.get("/data")
async def shop_data():
    return SHOP_DATA


def _serve(name: str) -> None:
    app.add_api_route(f"/{name}", lambda: SHOP_DATA[name], methods=["GET"], name=f"data_{name}")


for _name in SHOP_DATA:
    _serve(_name)


@app.get("/health")
async def health():
    return {"ok": True, "model": config.MODEL, "connected": client is not None}


@app.post("/chat")
async def chat(req: ChatRequest, request: Request):
    if client is None:
        return JSONResponse({"message": "The concierge has no API key. Set ANTHROPIC_API_KEY (or ANTHROPIC_KEY) in .env."}, status_code=503)
    if not req.action and not (req.message or "").strip():
        return JSONResponse({"message": "Send a message or an action."}, status_code=400)
    return StreamingResponse(
        run_turn(req, request),
        media_type="application/x-ndjson",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("main:app", host="127.0.0.1", port=config.PORT)
