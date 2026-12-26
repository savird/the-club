"""Guest carts: starting one, and carrying it into an account. The cart itself is read and changed
at /cart?guest=<id> (cart.py), the same as a member's."""
import time
from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from app.agent import shop
from app.store import call_log, cart_store, guests, kv

router = APIRouter(prefix="/guests")


@router.post("")
def guest_new():
    """`code` is what the guest reads out to the team; `id` opens the cart and stays in their browser."""
    g = guests.create()
    return {"id": g["id"], "code": g["code"]}


class GuestJoin(BaseModel):
    guest: str = Field(max_length=40)
    member: str = Field(max_length=40)


@router.post("/join")
def guest_join(req: GuestJoin):
    """The guest signed up or signed in: what's in their cart, team edits included, becomes the
    member's cart. An empty one leaves the member's cart as it was."""
    if req.member not in shop.MEMBERS:
        raise HTTPException(400, "No such member.")
    with kv.lock(f"club:guest-join:{req.guest}"):  # two tabs joining at once move it once
        g = guests.get(req.guest)
        if not g:
            raise HTTPException(404, "That guest cart is gone.")
        if not g["member"]:
            guests.joined(g, req.member)  # first, so a team edit from here on lands in the member's cart
            lines = cart_store.lines(g["id"])
            if lines:
                cart_store.replace(req.member, lines, source="web")
    return cart_store.since(g["member"] or req.member, 0)


# ------------------------------------------------------------ the team's side (the shop checks the admin's sign-in first)

team = APIRouter(prefix="/admin/guests")
RECENT_S = 60 * 60 * 12
RECENT_MAX = 12


def _team_view(g: dict, phone: str = "", at: float | None = None) -> dict:
    """A guest as the team sees them. Never the id: that would open the cart as the guest."""
    return {"code": g["code"], "phone": phone, "at": at or g["at"], "member": g["member"],
            "cart": cart_store.since(g["member"] or g["id"], 0)}


@team.get("")
def team_guests(code: str = ""):
    """The guests who called lately, newest first, each with their live cart; plus the one whose
    code the team typed in."""
    seen: dict[str, dict] = {}
    now = time.time()
    for c in call_log.all_calls():
        if len(seen) >= RECENT_MAX or now - c["at"] > RECENT_S:
            break
        if c.get("guest") and c["guest"] not in seen and (g := guests.by_code(c["guest"])):
            seen[c["guest"]] = _team_view(g, c["phone"], c["at"])
    found = guests.by_code(code)
    if found and found["code"] not in seen:
        seen[found["code"]] = _team_view(found)
    return {"guests": list(seen.values()), "found": found["code"] if found else None}


class GuestCartChange(BaseModel):
    op: Literal["add", "set", "remove"]
    id: str = Field(max_length=40)
    qty: int = Field(default=1, ge=0, le=50)


@team.post("/{code}/cart")
def team_change_cart(code: str, req: GuestCartChange):
    """The team changes a guest's cart while they're on the phone; it shows on the guest's screen
    right away. If the guest has joined since, it's their member cart that changes."""
    g = guests.by_code(code)
    if not g:
        raise HTTPException(404, "No guest has that cart code.")
    if req.id not in shop.BY_ID:
        raise HTTPException(400, "No such product.")
    op = "remove" if req.op == "set" and req.qty == 0 else req.op
    cart_store.apply(g["member"] or g["id"], op, req.id, req.qty or 1, source="admin")
    return {"ok": True, "guest": _team_view(g)}
