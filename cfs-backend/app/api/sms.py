"""Texting Nora: the bridge's controls, and the SMS providers' webhooks (passed on by the shop)."""
import json
import logging

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field

from app.agent.turn import client, run_turn
from app.channels import sendblue_sms, sms_bridge, twilio_sms

log = logging.getLogger("nora")

router = APIRouter()


@router.get("/sms/status")
async def sms_status():
    return sms_bridge.status()


@router.post("/sms/start")
async def sms_start():
    if client is None:
        return JSONResponse({"message": "No API key."}, status_code=503)
    try:
        return sms_bridge.start(run_turn)
    except Exception as e:
        return JSONResponse({"message": str(e)}, status_code=400)


@router.post("/sms/stop")
async def sms_stop():
    """Kill switch: Nora stops reading and answering texts immediately."""
    sms_bridge.stop()
    return sms_bridge.status()


@router.post("/sms/reset")
async def sms_reset():
    """Forget every text conversation and cart (between rehearsals)."""
    return sms_bridge.reset()


@router.post("/sms/weekly")
async def sms_weekly():
    """Nora texts this week's picks to the registered member (the weekly routine, on demand)."""
    try:
        return await sms_bridge.send_weekly()
    except Exception as e:
        return JSONResponse({"message": str(e)}, status_code=400)


class SmsRegister(BaseModel):
    phone: str = Field(min_length=7, max_length=30)


@router.post("/sms/register")
async def sms_register(req: SmsRegister):
    """The join flow registers the member's mobile so they can text Nora (no separate login)."""
    try:
        s = sms_bridge.register(req.phone)
        return {"ok": True, "nora_number": s["nora_number"], "texting": s["active"]}
    except ValueError as e:
        return JSONResponse({"message": str(e)}, status_code=400)


@router.get("/sms/info")
async def sms_info():
    """What the website shows: whether texting is live, and Nora's number."""
    s = sms_bridge.status()
    return {"texting": s["active"], "nora_number": s["nora_number"]}


class SmsInject(BaseModel):
    handle: str = Field(min_length=3, max_length=100)
    text: str = Field(min_length=1, max_length=2000)


@router.post("/sms/inject")
async def sms_inject(req: SmsInject):
    """Dry run only (NORA_SMS_DRY_RUN=1): pretend an allowed number texted Nora."""
    try:
        sms_bridge.inject(req.handle, req.text)
        return {"ok": True}
    except Exception as e:
        return JSONResponse({"message": str(e)}, status_code=400)


EMPTY_TWIML = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>'


@router.post("/sms/twilio")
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


@router.post("/sms/sendblue")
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


@router.post("/sms/poll")
async def sms_poll(request: Request):
    """Hosted: every 15 minutes, answer recent texts Sendblue never delivered to the webhook."""
    if not sms_bridge.HOSTED:
        return {"ok": True, "answered": 0, "note": "only used when hosted"}
    sms_bridge.learn_public_url(request.headers.get("x-club-origin", ""))
    return {"ok": True, "answered": await sms_bridge.catch_up(run_turn)}
