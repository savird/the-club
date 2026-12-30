"""A customer's own account: signing in, joining, a new password, their details, addresses and orders.

Joining goes: a username, password and mobile number (/start), the ID check (/id), a text to Val from that
number (/text/state), then /join makes the account.
On a computer, a code can hand the ID photos to their phone (/id/phone); the phone has no other way in.
Each step is remembered here under a ticket, so the page can't skip one or claim it passed.
A forgotten password goes: a code texted to the account's number (/code, /verify), then /password.
"""
import time
from typing import Any, Literal

from fastapi import APIRouter, Depends, Header
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, field_validator

from app.agent import shop
from app.agent import verify as id_check
from app.api import verify as id_api
from app.channels import sms_bridge
from app.core import admin_auth, codes, member_auth, passwords
from app.store import accounts, admins, join_text, kv, orders, pilot_rules

router = APIRouter(prefix="/account")

SAMPLE_ID = sms_bridge.DRY_RUN  # rehearsals and tests may join without a real card


def _sample_ok(admin_session: str) -> bool:
    """May they join with a sample ID? On a live site only an owner of Val who is signed in to the dashboard can,
    to try it out. Typing an owner's number proves nothing."""
    return SAMPLE_ID or (admin_auth.who(admin_session) or {}).get("role") == admins.OWNER


def _say(status: int, message: str, **more: Any) -> JSONResponse:
    return JSONResponse({"message": message, **more}, status_code=status)


def _wrong(*problems: passwords.Problem) -> JSONResponse:
    """What's wrong with each field, to show beside it."""
    return _say(problems[0].status, problems[0].message, errors={p.field: p.message for p in problems})


def _slow_down(e: passwords.TooMany) -> JSONResponse:
    return JSONResponse({"message": str(e)}, status_code=429, headers={"Retry-After": str(passwords.WINDOW_S)})


def view(a: dict) -> dict:
    return {"username": a.get("username") or ""} | {k: a[k] for k in ("id", "first", "last", "email", "phone", "plan", "since", "addresses")}


# ---------- signing in ----------


class Login(BaseModel):
    username: str = Field(max_length=60)
    password: str = Field(max_length=200)


@router.post("/login")
def login(req: Login, x_club_visitor: str = Header(default="")):
    try:
        done = member_auth.sign_in(req.username, req.password, x_club_visitor)
    except passwords.TooMany as e:
        return _slow_down(e)
    if not done:
        return _say(401, "That username and password don't match.")
    return {"token": done[0], "account": view(done[1])}


# ---------- getting back in, with a code texted to the account's number ----------


class CodeRequest(BaseModel):
    phone: str = Field(max_length=30)


@router.post("/code")
async def code(req: CodeRequest, x_club_visitor: str = Header(default="")):
    try:
        return {"request": await member_auth.send_code(req.phone, x_club_visitor)}
    except codes.Limited as e:
        return _say(400, str(e))


class CodeCheck(CodeRequest):
    request: str = Field(max_length=60)
    code: str = Field(min_length=1, max_length=12)


@router.post("/verify")
def verify(req: CodeCheck):
    """The code only allows a new password. It doesn't sign anyone in."""
    done = member_auth.verify(req.phone, req.request, req.code)
    if not done:
        return _say(401, "That code didn't work. Check it, or send a new one.")
    return {"reset": done[0], "username": done[1].get("username") or ""}


class NewPassword(BaseModel):
    reset: str = Field(max_length=60)
    username: str = Field(default="", max_length=60)  # only for an account that has none yet
    password: str = Field(max_length=200)
    confirm: str = Field(max_length=200)


@router.post("/password")
def new_password(req: NewPassword):
    a = member_auth.resetting(req.reset)
    if not a:
        return _say(401, "That took too long. Ask for a new code.")
    try:
        name = a.get("username") or passwords.username(req.username)
        passwords.check_pair(req.password, req.confirm, name)
    except passwords.Problem as e:
        return _wrong(e)
    saved = accounts.set_login(a, passwords.hashed(req.password), name)
    if not saved:
        return _wrong(passwords.Problem("username", TAKEN, 409))
    member_auth.end_reset(req.reset)
    return {"token": member_auth.start(saved), "account": view(saved)}


# ---------- joining ----------

TAKEN = "That username is taken. Try another."
HAS_ACCOUNT = "That number already has an account. Sign in, or reset your password."


class Start(BaseModel):
    username: str = Field(max_length=60)
    password: str = Field(max_length=200)
    confirm: str = Field(max_length=200)
    phone: str = Field(max_length=30)
    ticket: str = Field(default="", max_length=60)  # they went back to change something: their ID check is kept


@router.post("/start")
def begin(req: Start, x_club_visitor: str = Header(default=""), x_admin_session: str = Header(default="")):
    """The first step of joining. Only the password's hash is kept while they finish."""
    try:
        passwords.limit("join", x_club_visitor, 40)
    except passwords.TooMany:
        return _say(429, "That's a lot of tries in a row. Try again in an hour.")
    wrong, name = [], ""
    try:
        name = passwords.username(req.username)
        if accounts.login(name):
            raise passwords.Problem("username", TAKEN, 409)
    except passwords.Problem as e:
        wrong.append(e)
    try:
        passwords.check_pair(req.password, req.confirm, name)
    except passwords.Problem as e:
        wrong.append(e)
    d = admins.phone10(req.phone)
    if not d:
        wrong.append(passwords.Problem("phone", "Enter a 10-digit US mobile number."))
    elif accounts.by_phone(d):
        wrong.append(passwords.Problem("phone", HAS_ACCOUNT, 409))
    elif why := pilot_rules.join_problem(d):
        wrong.append(passwords.Problem("phone", why, 403))
    if wrong:
        return _wrong(*wrong)
    join_text.expect(d)
    before = member_auth.ticket(req.ticket) or {}
    member_auth.end_ticket(req.ticket)
    return {"ticket": member_auth.new_ticket({"phone": d, "username": name, "hash": passwords.hashed(req.password),
                                              **({"id_check": before["id_check"]} if before.get("id_check") else {})}),
            "sample_id": _sample_ok(x_admin_session)}


class IdPhotos(BaseModel):
    ticket: str = Field(max_length=60)
    name: str = Field(min_length=1, max_length=80)
    dob: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    image: str = Field(default="", max_length=9_000_000)
    back: str = Field(default="", max_length=9_000_000)
    sample: bool = False


GONE = "Your sign-up timed out. Enter your details again."
TOO_MANY_IDS = "That's a lot of ID checks in a row. Try again in an hour."
CODE_ENDED = "This code has stopped working. Scan the one on your computer again."


@router.post("/id")
async def check_id(req: IdPhotos, x_club_visitor: str = Header(default=""), x_admin_session: str = Header(default="")):
    """Check their ID against the name and birth date they gave. Only the result is kept, never the photos."""
    t = member_auth.ticket(req.ticket)
    if not t:
        return _say(401, GONE)
    try:
        passwords.limit("id", x_club_visitor, 30)  # reading a photo costs money, and anyone can get this far
    except passwords.TooMany:
        return _say(429, TOO_MANY_IDS)
    sample_ok = _sample_ok(x_admin_session)
    if req.sample and sample_ok:
        read = {"readable": True, "document_kind": "passport", "full_name": req.name, "date_of_birth": req.dob,
                "expiration_date": "2099-01-01", "document_number": "SAMPLE0000", "issuer": "Sample", "marked_sample": True}
        result: Any = id_check.check_id(read, req.name, req.dob)
    else:
        result = await _read_id(req.image, req.back, req.name, req.dob, sample_ok)
        if isinstance(result, JSONResponse):
            return result
    member_auth.note_id(req.ticket, _checked(result, req.name))
    return result


async def _read_id(image: str, back: str, name: str, dob: str, sample_ok: bool) -> Any:
    if len(image) < 32:
        return _say(400, "Add a photo of the front of your ID.")
    result = await id_api.verify_document(id_api.VerifyRequest(kind="id", image=image, back=back, name=name, dob=dob))
    if not isinstance(result, JSONResponse) and result["ok"] and result["fields"].get("marked_sample") and not sample_ok:
        result.update(ok=False, problems=["That's a sample card. Use your own ID."])
    return result


def _checked(result: dict, name: str) -> dict:
    return {"ok": result["ok"], "name": name.strip(), "at": time.time()}


class ForPhone(BaseModel):
    ticket: str = Field(max_length=60)
    name: str = Field(min_length=1, max_length=80)
    dob: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")


@router.post("/id/phone")
def id_by_phone(req: ForPhone):
    """A code for their phone to take the ID photos with. An earlier one stops working."""
    link = member_auth.id_link(req.ticket, req.name.strip(), req.dob)
    return {"link": link} if link else _say(401, GONE)


class LinkState(BaseModel):
    ticket: str = Field(max_length=60)
    link: str = Field(max_length=60)


@router.post("/id/phone/state")
def id_by_phone_state(req: LinkState):
    """The computer asks how the phone is doing."""
    state = member_auth.id_link_state(req.ticket, req.link)
    return {"state": state} if state else _say(401, GONE)


# The next two are for the phone, which has no sign-in and, on the private demo, no site password: the code is all it has.


class PhoneLink(BaseModel):
    link: str = Field(max_length=60)


@router.post("/id/phone/open")
def phone_opened(req: PhoneLink):
    r = member_auth.from_phone(req.link)
    if not r:
        return _say(410, CODE_ENDED)
    return {"first": (r["name"].split() or [""])[0], "done": r["state"] == "done"}


class PhonePhotos(PhoneLink):
    image: str = Field(default="", max_length=9_000_000)
    back: str = Field(default="", max_length=9_000_000)


@router.post("/id/phone/photos")
async def phone_photos(req: PhonePhotos, x_club_visitor: str = Header(default="")):
    """The same check as /id. The phone hears only whether it passed and what to fix, not what was read."""
    r = member_auth.from_phone(req.link)
    if not r:
        return _say(410, CODE_ENDED)
    if r["state"] == "done":
        return {"passed": True, "problems": []}
    try:
        passwords.limit("id", x_club_visitor, 30)
        passwords.limit("id-phone", r["ticket"], 10)
    except passwords.TooMany:
        return _say(429, TOO_MANY_IDS)
    member_auth.phone_says(r, "reading")
    result = await _read_id(req.image, req.back, r["name"], r["dob"], SAMPLE_ID)
    if isinstance(result, JSONResponse):
        member_auth.phone_says(r, "retry")
        return result
    if not member_auth.phone_says(r, "done" if result["ok"] else "retry", _checked(result, r["name"])):
        return _say(410, CODE_ENDED)  # the details on the computer changed while it was being read
    return {"passed": result["ok"], "problems": result["problems"]}


class TextState(BaseModel):
    ticket: str = Field(max_length=60)


@router.post("/text/state")
def text_state(req: TextState):
    """The page asks whether their text to Val has come, and which number to send it to."""
    t = member_auth.ticket(req.ticket)
    if not t:
        return _say(401, GONE)
    needed = sms_bridge.join_text_needed()
    if needed and not join_text.came(t["phone"]):
        join_text.expect(t["phone"])
        sms_bridge.look_for_join_text(t["phone"])
    return {"needed": needed, "came": not needed or join_text.came(t["phone"]), "number": sms_bridge.NORA_NUMBER}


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
    if sms_bridge.join_text_needed() and not join_text.came(t["phone"]):
        return _say(409, "Text Val from the mobile number you entered to finish joining.")
    first, _, last = passed["name"].partition(" ")
    with kv.lock(pilot_rules.JOINED):  # one at a time, so two can't take the last place on the pilot
        a = accounts.get(t["mid"])  # sent twice: the first one made it
        if not a:
            if not accounts.by_phone(t["phone"]) and (why := pilot_rules.join_problem(t["phone"])):  # the list may have changed since /start
                return _wrong(passwords.Problem("phone", why, 403))
            a = accounts.create(t["phone"], first=first, last=last.strip(), email=req.email, plan=f"Val {req.plan}", id_checked_at=passed["at"],
                                mid=t["mid"], username=t["username"], hashed=t["hash"])
        if a:
            pilot_rules.note_joined(a["id"])
    if not a:  # someone took the username or the number while they were joining
        return _wrong(passwords.Problem("username", TAKEN, 409) if accounts.login(t["username"]) else passwords.Problem("phone", HAS_ACCOUNT, 409))
    token = member_auth.start(a)
    member_auth.end_ticket(req.ticket)
    join_text.done(a["phone"])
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
