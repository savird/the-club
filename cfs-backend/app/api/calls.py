"""Reaching a person by phone: placing calls, the phone service's reports, and the admin's call queue."""
from urllib.parse import parse_qsl

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field

from app.agent import shop
from app.channels import rep_call
from app.store import call_log, guests

router = APIRouter()


class CallPlace(BaseModel):
    member_id: str | None = Field(default=None, max_length=40)
    phone: str = Field(default="", max_length=40)
    guest: str | None = Field(default=None, max_length=40)


@router.post("/calls/place")
def calls_place(req: CallPlace, request: Request):
    """"Speak to someone". A member is called on the number in their profile, never one the page
    sends; a guest gives the number to call."""
    m = shop.MEMBERS.get(req.member_id or "")
    guest = None if m else guests.get(req.guest)
    r = rep_call.place(
        phone=m["phone"] if m else req.phone, member=m["id"] if m else None, guest=guest["code"] if guest else None, via="button",
        visitor=request.headers.get("x-club-visitor", ""), origin=request.headers.get("x-club-origin", ""),
    )
    return JSONResponse(r, status_code=200 if r["ok"] else 502 if r["call"] else 400)


class CallBack(BaseModel):
    member: str | None = Field(default=None, max_length=40)
    call: str | None = Field(default=None, max_length=40)


@router.post("/calls/callback")
def calls_back(req: CallBack, request: Request):
    """The team calls someone back: a member, or whoever a call in the queue came from. (The shop
    checks the admin's sign-in first.) Following up on a call handles it."""
    prev = call_log.get(req.call) if req.call else None
    m = shop.MEMBERS.get(req.member or (prev or {}).get("member") or "")
    phone = m["phone"] if m else (prev or {}).get("phone", "")
    if not phone:
        return JSONResponse({"message": "There's no phone number to call."}, status_code=400)
    r = rep_call.place(phone=phone, member=m["id"] if m else None, guest=(prev or {}).get("guest"), via="callback",
                       origin=request.headers.get("x-club-origin", ""))
    if not r["ok"]:
        if r["call"]:  # the original is still waiting in the queue; one entry is enough
            call_log.update(r["call"], resolved=True)
        return JSONResponse({"message": "The call couldn't be placed."}, status_code=502)
    if prev:
        call_log.update(prev["id"], resolved=True)
    return r


@router.get("/calls/{cid}/status")
def calls_status(cid: str):
    """How a call is going, for the page that asked for it."""
    return rep_call.status(cid) or JSONResponse({"message": "No such call."}, status_code=404)


async def _form(request: Request) -> dict[str, str]:
    return dict(parse_qsl((await request.body()).decode(errors="replace"), keep_blank_values=True))


@router.post("/calls/texml")
async def calls_texml(request: Request, step: str = "", call: str = "", key: str = ""):
    """The phone service asks what to do next on a call."""
    form = {**request.query_params, **await _form(request)}
    xml = rep_call.texml(step, call, key, form, request.headers.get("x-club-origin", ""))
    return Response(xml, media_type="text/xml")


@router.post("/calls/report")
async def calls_report(request: Request, call: str = "", key: str = ""):
    """The phone service reports how the caller's leg is going."""
    rep_call.report(call, key, (await _form(request)).get("CallStatus", ""))
    return Response(status_code=204)


class CallUpdate(BaseModel):
    resolved: bool


@router.patch("/calls/{cid}")
def calls_update(cid: str, req: CallUpdate):
    """The team marks a call handled, or reopens it."""
    return call_log.update(cid, resolved=req.resolved) or JSONResponse({"message": "No such call."}, status_code=404)
