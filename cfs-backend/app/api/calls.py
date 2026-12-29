"""Reaching a person by phone: placing calls, the phone service's reports, the team's call queue, and
who support calls ring."""
import asyncio
from urllib.parse import parse_qsl

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field

from app.channels import rep_call, support
from app.channels.team import TeamError
from app.core import admin_auth, member_auth
from app.store import cart_codes, guests, shifts

router = APIRouter()
team = APIRouter(prefix="/admin")


class CallPlace(BaseModel):
    phone: str = Field(default="", max_length=40)
    guest: str | None = Field(default=None, max_length=40)


@router.post("/calls/place")
def calls_place(req: CallPlace, request: Request, m: dict | None = Depends(member_auth.maybe)):
    """"Speak to someone". A signed-in member is called on their own number, never one the page
    sends; a guest gives the number to call."""
    guest = None if m else guests.get(req.guest)
    r = rep_call.place(
        phone=m["phone"] if m else req.phone, member=m["id"] if m else None, guest=cart_codes.issue(guest["id"])["code"] if guest else None, via="button",
        visitor=request.headers.get("x-club-visitor", ""), origin=request.headers.get("x-club-origin", ""),
    )
    return JSONResponse(r, status_code=200 if r["ok"] else 502 if r["call"] else 400)


class CallBack(BaseModel):
    member: str | None = Field(default=None, max_length=40)
    call: str | None = Field(default=None, max_length=40)


@team.post("/calls/callback")
def calls_back(req: CallBack, request: Request, _me: dict = Depends(admin_auth.require("calls.handle"))):
    """The team calls someone back: a member, or whoever a call in the queue came from. Following up on a call handles it."""
    try:
        return support.call_back(req.member, req.call, request.headers.get("x-club-origin", ""))
    except TeamError as e:
        return JSONResponse({"message": e.message}, status_code=e.status)


@router.get("/calls/{cid}/status")
def calls_status(cid: str):
    """How a call is going, for the page that asked for it."""
    return rep_call.status(cid) or JSONResponse({"message": "No such call."}, status_code=404)


async def _form(request: Request) -> dict[str, str]:
    return dict(parse_qsl((await request.body()).decode(errors="replace"), keep_blank_values=True))


@router.post("/calls/texml")
async def calls_texml(request: Request, step: str = "", call: str = "", key: str = ""):
    """The phone service asks what to do next on a call."""
    posted = await _form(request)
    form = {**request.query_params, **posted}
    # Someone dialing Val: the answer names the support person's phone, so only the phone service may ask.
    if not step and not rep_call.from_service(form, posted, str(request.url.query), request.headers):
        return Response(rep_call.SORRY, media_type="text/xml")
    xml = await asyncio.to_thread(rep_call.texml, step, call, key, form, request.headers.get("x-club-origin", ""))
    return Response(xml, media_type="text/xml")


@router.post("/calls/report")
async def calls_report(request: Request, call: str = "", key: str = ""):
    """The phone service reports how the caller's leg is going."""
    await asyncio.to_thread(rep_call.report, call, key, (await _form(request)).get("CallStatus", ""))
    return Response(status_code=204)


class CallUpdate(BaseModel):
    resolved: bool


@team.patch("/calls/{cid}")
def calls_update(cid: str, req: CallUpdate, _me: dict = Depends(admin_auth.require("calls.handle"))):
    """The team marks a call handled, or reopens it."""
    try:
        return support.set_handled(cid, req.resolved)
    except TeamError as e:
        return JSONResponse({"message": e.message}, status_code=e.status)


# ------------------------------------------------------------ who support calls ring

def _shift(me: dict) -> dict:
    on, usual = {p["phone"]: p["since"] for p in shifts.on_shift()}, shifts.usual()
    return {
        "me": me["phone"],
        # in the order they're rung, then everyone else who could go on
        "team": sorted(({"phone": a["phone"], "name": a["name"], "since": on.get(a["phone"]), "calls_only": bool(a.get("calls_only"))} for a in shifts.people().values()),
                       key=lambda p: (p["since"] is None, list(on).index(p["phone"]) if p["phone"] in on else 0, p["name"])),
        "usual": usual if not on and rep_call.next_rep() else None,  # nobody is on, so the usual support number rings
    }


@team.get("/shift")
def shift(me: dict = Depends(admin_auth.require("calls.view"))):
    return _shift(me)


class ShiftChange(BaseModel):
    on: str | None = Field(default=None, max_length=20)  # a teammate's number
    off: str | None = Field(default=None, max_length=20)


@team.post("/shift")
def shift_change(req: ShiftChange, me: dict = Depends(admin_auth.require("calls.handle"))):
    """Turn someone's support calls on or off. Both together is a hand-off: `on` takes `off`'s place."""
    try:
        support.change_shift(me, req.on, req.off)
    except TeamError as e:
        return JSONResponse({"message": e.message}, status_code=e.status)
    return _shift(me)


class CallTaker(BaseModel):
    name: str = Field(max_length=60)
    phone: str = Field(max_length=30)


def _people(me: dict, change) -> dict | JSONResponse:
    try:
        change()
    except ValueError as e:
        return JSONResponse({"message": str(e)}, status_code=400)
    except OSError:
        return JSONResponse({"message": "Couldn't save the change. Try again."}, status_code=503)
    return _shift(me)


@team.post("/shift/people")
def call_taker_add(req: CallTaker, me: dict = Depends(admin_auth.require("admins.manage"))):
    """Add a number that takes support calls and nothing else (owners only)."""
    return _people(me, lambda: shifts.add_other(req.phone, req.name, by=me["phone"]))


@team.delete("/shift/people/{phone}")
def call_taker_remove(phone: str, me: dict = Depends(admin_auth.require("admins.manage"))):
    return _people(me, lambda: shifts.remove_other(phone))
