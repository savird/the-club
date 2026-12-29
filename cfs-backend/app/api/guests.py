"""Guest carts: starting one, and carrying it into an account. The cart itself is read and changed
at /cart?guest=<id> (cart.py), the same as a member's."""
import time
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.channels import support
from app.channels.team import TeamError
from app.core import admin_auth, member_auth
from app.store import accounts, admins, call_log, cart_codes, cart_store, guests, kv

router = APIRouter(prefix="/guests")


@router.post("")
def guest_new():
    """`id` opens the cart and stays in their browser. What they read out to the team is a cart code (POST /cart/code)."""
    return {"id": guests.create()["id"]}


class GuestJoin(BaseModel):
    guest: str = Field(max_length=40)


@router.post("/join")
def guest_join(req: GuestJoin, me: dict = Depends(member_auth.signed_in)):
    """The guest signed up or signed in: what's in their cart, team edits included, becomes the
    member's cart. An empty one leaves the member's cart as it was."""
    with kv.lock(f"club:guest-join:{req.guest}"):  # two tabs joining at once move it once
        g = guests.get(req.guest)
        if not g:
            raise HTTPException(404, "That guest cart is gone.")
        if not g["member"]:
            guests.joined(g, me["id"])  # first, so a team edit from here on lands in the member's cart
            lines = cart_store.lines(g["id"])
            if lines:
                cart_store.replace(me["id"], lines, source="web")
        elif g["member"] != me["id"]:
            raise HTTPException(404, "That guest cart is gone.")
    return cart_store.since(me["id"], 0)


# ------------------------------------------------------------ the team's side

team = APIRouter(prefix="/admin/guests")
RECENT_S = 60 * 60 * 12
RECENT_MAX = 12


def _team_view(code: str, g: dict, phone: str = "", at: float | None = None) -> dict:
    """A guest as the team sees them. Never the id: that would open the cart as the guest."""
    return {"code": code, "phone": phone, "at": at or g["at"], "member": g["member"], "guest": True,
            "cart": cart_store.since(g["member"] or g["id"], 0), "details": g.get("details") or {}}


def _opened(code: str, me: dict) -> dict:
    """The one cart a code opens, a guest's or a member's. Raises TeamError."""
    found = support.open_code(code, me)
    if g := guests.get(found["cart"]):
        return _team_view(found["code"], g)
    m = accounts.get(found["cart"])
    if not m:
        raise TeamError(404, "That cart is gone. Ask them to open the screen again for a new code.")
    return {"code": found["code"], "phone": m["phone"], "at": found["expires"] - cart_codes.TTL_S, "member": m["id"], "guest": False,
            "cart": cart_store.since(m["id"], 0), "details": {}}


@team.get("")
def team_guests(code: str = Query("", max_length=12), me: dict = Depends(admin_auth.require("carts.view"))):
    """The guests who called lately, newest first, each with their live cart; plus the cart whose code the
    team typed in. `problem` says why that code opened nothing: wrong, expired, or too many tries."""
    seen: dict[str, dict] = {}
    now = time.time()
    for c in call_log.all_calls():
        if len(seen) >= RECENT_MAX or now - c["at"] > RECENT_S:
            break
        if c.get("guest") and c["guest"] not in seen and (g := guests.by_code(c["guest"])):
            seen[c["guest"]] = _team_view(c["guest"], g, c["phone"], c["at"])
    found, problem = None, ""
    if code:
        try:
            found = _opened(code, me)
            seen.setdefault(found["code"], found)
        except TeamError as e:
            problem = e.message
    return {"guests": list(seen.values()), "found": found["code"] if found else None, "problem": problem}


class GuestCartChange(BaseModel):
    op: Literal["add", "set", "remove"]
    id: str = Field(max_length=40)
    qty: int = Field(default=1, ge=0, le=50)


@team.post("/{code}/cart")
def team_change_cart(code: str, req: GuestCartChange, me: dict = Depends(admin_auth.require("carts.change"))):
    """The team changes a guest's cart while they're on the phone; it shows on the guest's screen
    right away. If the guest has joined since, it's their member cart that changes. (By text:
    channels/support_text.py, through the same support.change_cart.)"""
    try:
        support.change_cart(support.cart_named(code, me)[0], req.op, req.id, req.qty or (1 if req.op == "add" else 0))
        return {"ok": True, "guest": _opened(code, me)}
    except TeamError as e:
        return JSONResponse({"message": e.message}, status_code=e.status)


# ------------------------------------------------------------ help with signing up

class Details(BaseModel):
    """All the team can fill in for someone who is signing up. Anything else in the request is refused:
    passwords, bank and card details, ID and date of birth are only ever typed on the customer's screen."""
    model_config = ConfigDict(extra="forbid")
    name: str | None = Field(default=None, max_length=80)
    email: str | None = Field(default=None, max_length=120, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
    mobile: str | None = Field(default=None, max_length=20)

    @field_validator("name")
    @classmethod
    def _a_name(cls, v: str | None) -> str | None:
        v = " ".join((v or "").split())
        if not v:
            return None
        if any(ch.isdigit() for ch in v):  # not a place to park a card or account number
            raise ValueError("A name has no numbers in it.")
        return v

    @field_validator("mobile")
    @classmethod
    def _a_us_number(cls, v: str | None) -> str | None:
        if v and not admins.phone10(v):
            raise ValueError("Enter a 10-digit US mobile number.")
        return admins.phone10(v or "")


@team.patch("/{code}/details")
def team_details(code: str, req: Details, me: dict = Depends(admin_auth.require("calls.handle"))):
    """Suggest a guest's name, email or mobile. Their screen offers it; they decide whether to use it."""
    try:
        g = guests.get(support.open_code(code, me)["cart"])
    except TeamError as e:
        return JSONResponse({"message": e.message}, status_code=e.status)
    if not g:
        raise HTTPException(409, "They've already joined.")  # a member's code
    if g["member"]:
        raise HTTPException(409, "They've already joined.")
    guests.update(g["id"], details={**(g.get("details") or {}), **req.model_dump(exclude_none=True)})
    return {"ok": True, "guest": _team_view(cart_codes.clean(code), guests.get(g["id"]))}


class GuestAsk(BaseModel):
    guest: str = Field(max_length=40)


@router.post("/details")
def guest_details(req: GuestAsk):
    """What the team suggested, for the guest's own sign-up page."""
    g = guests.get(req.guest)
    if not g:
        raise HTTPException(404, "That guest cart is gone.")
    return {"details": g.get("details") or {}}
