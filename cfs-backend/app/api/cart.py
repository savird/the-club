"""Each member's shared cart: the site polls it, so changes made by text or by the team show up live."""
from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.agent.turn import CartLine
from app.channels import sms_bridge
from app.core import member_auth
from app.store import cart_codes, cart_store, guests, realtime

router = APIRouter()


class CartPut(BaseModel):
    lines: list[CartLine] = Field(default_factory=list, max_length=60)
    base: int | None = None  # the version this change was made from; leave it out to overwrite whatever is there


GONE = JSONResponse({"message": "That guest cart is gone."}, status_code=404)  # expired, or its guest has joined

SIGN_IN = JSONResponse({"message": "Sign in to your Val account."}, status_code=401)


def _still(me: dict | None, member: str) -> bool:
    """The page says whose cart it's showing. If someone else has signed in since (in another tab), it must
    look again first, not write one person's cart into the other's."""
    return bool(me) and (not member or member == me["id"])


def _guest(gid: str) -> dict | None:
    g = guests.get(gid)
    return g if g and not g["member"] else None


def _with_live(cart: str, since: int) -> dict:
    return {**cart_store.since(cart, since), "live": realtime.page("cart", cart)}


@router.get("/cart")
def cart_get(request: Request, since: int = 0, guest: str = "", member: str = "", me: dict | None = Depends(member_auth.maybe)):
    """The signed-in member's shared cart, or a guest's. `live` is where the page hears that it changed
    (by text, by the team, in another tab), so it can ask here again; without it, the page asks often."""
    origin = request.headers.get("x-club-origin")
    if origin:
        sms_bridge.learn_public_url(origin)
    if guest:
        g = _guest(guest)
        return _with_live(g["id"], since) if g else GONE
    return _with_live(me["id"], since) if _still(me, member) else SIGN_IN


@router.put("/cart")
def cart_put(req: CartPut, guest: str = "", member: str = "", me: dict | None = Depends(member_auth.maybe)):
    """The site's own changes (adds, removals, quantity, Val in the web chat). 409 with the current cart when
    someone else changed it since `base`; the site combines the two and sends again."""
    if guest:
        g = _guest(guest)
        if not g:
            return GONE
        guests.touch(g)
        cart = g["id"]
    elif me and _still(me, member):
        cart = me["id"]
    else:
        return SIGN_IN
    try:
        v = cart_store.replace(cart, [l.model_dump() for l in req.lines], source="web", base=req.base)
    except cart_store.Moved as ex:
        return JSONResponse(ex.cart, status_code=409)
    return {"v": v}


@router.post("/cart/code")
def cart_code(guest: str = "", member: str = "", me: dict | None = Depends(member_auth.maybe)):
    """The short code this shopper reads out so the team can open their cart: {"code", "expires"}."""
    if guest:
        g = _guest(guest)
        return cart_codes.issue(g["id"]) if g else GONE
    return cart_codes.issue(me["id"]) if me and _still(me, member) else SIGN_IN
