"""Each member's shared cart: the site polls it, so changes made by text or by the team show up live."""
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.agent.turn import CartLine
from app.channels import sms_bridge
from app.store import cart_store

router = APIRouter()


class CartPut(BaseModel):
    lines: list[CartLine] = Field(default_factory=list, max_length=60)
    base: int | None = None  # the version this change was made from; leave it out to overwrite whatever is there


@router.get("/cart")
def cart_get(request: Request, since: int = 0, member: str = ""):
    """A member's shared cart. The site polls this so changes made by text appear right away."""
    origin = request.headers.get("x-club-origin")
    if origin:
        sms_bridge.learn_public_url(origin)
    return cart_store.since(member, since)


@router.put("/cart")
def cart_put(req: CartPut, member: str = ""):
    """The site's own changes (adds, removals, quantity, Val in the web chat). 409 with the current cart when
    someone else changed it since `base`; the site combines the two and sends again."""
    try:
        v = cart_store.replace(member, [l.model_dump() for l in req.lines], source="web", base=req.base)
    except cart_store.Moved as ex:
        return JSONResponse(ex.cart, status_code=409)
    return {"v": v}
