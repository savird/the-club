"""Each member's shared cart: the site polls it, so changes made by text or by the team show up live."""
from fastapi import APIRouter, Request
from pydantic import BaseModel, Field

from app.agent.turn import CartLine
from app.channels import sms_bridge
from app.store import cart_store

router = APIRouter()


class CartPut(BaseModel):
    lines: list[CartLine] = Field(default_factory=list, max_length=60)


@router.get("/cart")
def cart_get(request: Request, since: int = 0, member: str = ""):
    """A member's shared cart. The site polls this so changes made by text appear right away."""
    origin = request.headers.get("x-club-origin")
    if origin:
        sms_bridge.learn_public_url(origin)
    return cart_store.since(member, since)


@router.put("/cart")
def cart_put(req: CartPut, member: str = ""):
    """The site's own changes (adds, quantity, Nora in the web chat)."""
    v = cart_store.replace(member, [l.model_dump() for l in req.lines], source="web")
    return {"v": v}
