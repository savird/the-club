"""A customer's own account: signing in with a texted code, joining, their details, addresses and orders.

Joining goes: confirm the mobile number (/code, /verify), pass the ID check (/id), then /join makes the
account. Each step is remembered here under a ticket, so the page can't skip one or claim it passed.
"""
import time
from typing import Any, Literal

from fastapi import APIRouter, Depends, Header, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, field_validator

from app.agent import shop
from app.agent import verify as id_check
from app.api import verify as id_api
from app.channels import sms_bridge
from app.core import codes, member_auth
from app.store import accounts, admins, orders

router = APIRouter(prefix="/account")

SAMPLE_ID = sms_bridge.DRY_RUN  # rehearsals and tests may join without a real card


def _sample_ok(phone: str) -> bool:
    """May this confirmed number join with a sample ID? On a live site only an owner of Val can, to try it out."""
    return SAMPLE_ID or (admins.get(phone) or {}).get("role") == admins.OWNER


def _say(status: int, message: str, **more: Any) -> JSONResponse:
    return JSONResponse({"message": message, **more}, status_code=status)


def view(a: dict) -> dict:
    return {k: a[k] for k in ("id", "first", "last", "email", "phone", "plan", "since", "addresses")}


class CodeRequest(BaseModel):
    phone: str = Field(max_length=30)


@router.post("/code")
async def code(req: CodeRequest, request: Request):
    try:
        return {"request": await member_auth.send_code(req.phone, request.headers.get("x-club-visitor", ""))}
    except codes.Limited as e:
        return _say(429, str(e))


class CodeCheck(CodeRequest):
    request: str = Field(max_length=60)
    code: str = Field(min_length=1, max_length=12)


@router.post("/verify")
def verify(req: CodeCheck):
    done = member_auth.verify(req.phone, req.request, req.code)
    if not done:
        return _say(401, "That code didn't work. Check it, or send a new one.")
    if "account" in done:
        return {"token": done["token"], "account": view(done["account"])}
    return {"ticket": done["ticket"], "sample_id": _sample_ok(req.phone)}


class IdPhotos(BaseModel):
    ticket: str = Field(max_length=60)
    name: str = Field(min_length=1, max_length=80)
    dob: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    image: str = Field(default="", max_length=9_000_000)
    back: str = Field(default="", max_length=9_000_000)
    sample: bool = False


GONE = "Your sign-up timed out. Confirm your mobile number again."


@router.post("/id")
async def check_id(req: IdPhotos):
    """Check their ID against the name and birth date they gave. Only the result is kept, never the photos."""
    t = member_auth.ticket(req.ticket)
    if not t:
        return _say(401, GONE)
    sample_ok = _sample_ok(t["phone"])
    if req.sample and sample_ok:
        read = {"readable": True, "document_kind": "passport", "full_name": req.name, "date_of_birth": req.dob,
                "expiration_date": "2099-01-01", "document_number": "SAMPLE0000", "issuer": "Sample", "marked_sample": True}
        result: Any = id_check.check_id(read, req.name, req.dob)
    elif len(req.image) < 32:
        return _say(400, "Add a photo of the front of your ID.")
    else:
        result = await id_api.verify_document(id_api.VerifyRequest(kind="id", image=req.image, back=req.back, name=req.name, dob=req.dob))
        if isinstance(result, JSONResponse):
            return result
        if result["ok"] and result["fields"].get("marked_sample") and not sample_ok:
            result.update(ok=False, problems=["That's a sample card. Use your own ID."])
    member_auth.note_id(req.ticket, {"ok": result["ok"], "name": req.name.strip(), "at": time.time()})
    return result


class Join(BaseModel):
    ticket: str = Field(max_length=60)
    email: str = Field(max_length=120, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
    plan: Literal["Monthly", "Yearly"]


@router.post("/join")
def join(req: Join):
    t = member_auth.ticket(req.ticket)
    if not t:
        return _say(401, GONE)
    passed = t.get("id_check") or {}
    if not passed.get("ok"):
        return _say(409, "Your ID needs to be checked before you can join.")
    first, _, last = passed["name"].partition(" ")
    a = accounts.create(t["phone"], first=first, last=last.strip(), email=req.email, plan=f"Val {req.plan}", id_checked_at=passed["at"]) \
        or accounts.by_phone(t["phone"])  # sent twice: the first one made it
    if not a:
        return _say(503, "Couldn't create your account. Try again.")
    token = member_auth.start(a)
    member_auth.end_ticket(req.ticket)
    return {"token": token, "account": view(a)}


@router.get("/me")
def me(a: dict = Depends(member_auth.signed_in)):
    return view(a)


@router.post("/logout")
def logout(x_member_session: str = Header(default="")):
    member_auth.sign_out(x_member_session)
    return {"ok": True}


class Address(BaseModel):
    line: str = Field(min_length=5, max_length=200)
    label: str = Field(default="", max_length=40)
    location: tuple[float, float] | None = None  # [lng, lat]

    @field_validator("line", "label")
    @classmethod
    def _tidy(cls, v: str) -> str:
        return " ".join(v.split())

    @field_validator("location")
    @classmethod
    def _on_earth(cls, v: tuple[float, float] | None) -> tuple[float, float] | None:
        if v and not (-180 <= v[0] <= 180 and -90 <= v[1] <= 90):
            raise ValueError("That isn't a place.")
        return v


@router.post("/addresses")
def add_address(req: Address, a: dict = Depends(member_auth.signed_in)):
    saved = accounts.save_address(a["id"], req.line, req.label or req.line.split(",")[0][:40], list(req.location) if req.location else None)
    return view(saved or a)


@router.get("/orders")
def my_orders(a: dict = Depends(member_auth.signed_in)):
    """Their past orders, and what member prices and discounts (not promo codes) have saved them on the ones that weren't canceled."""
    mine, saved = orders.of(a["id"]), 0.0
    for o in mine:
        if o["status"] != "canceled" and (m := o.get("amounts")):
            saved += m["retail"] - m["items"]
    return {"saved": round(saved, 2), "orders": [
        {"id": o["id"], "placed_at": o["placed_at"], "status": o["status"], "total": o["total"], "lines": o["lines"],
         "items": [f"{shop.BY_ID[l['id']]['name']}{f' × {l["qty"]}' if l['qty'] > 1 else ''}" for l in o["lines"] if l["id"] in shop.BY_ID]}
        for o in mine]}
