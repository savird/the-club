"""Placed orders: saved by the website, followed by the tracking page, checked out by the team."""
from typing import Literal

from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.agent import shop
from app.agent.turn import CartLine
from app.api import driver
from app.channels import delivery, sms_bridge
from app.core import admin_auth
from app.store import cart_store, orders, pilot

router = APIRouter()


class OrderNew(BaseModel):
    id: str = Field(default="", max_length=20)
    member: str | None = Field(default=None, max_length=40)
    day: str = Field(default="Today", max_length=20)
    slot: str = Field(default="", max_length=40)
    address_label: str = Field(default="", max_length=40)
    address_line: str = Field(default="", max_length=200)
    lines: list[CartLine] = Field(default_factory=list, max_length=60)
    total: float = Field(default=0, ge=0, le=100000)
    tip: float = Field(default=0, ge=0, le=1000)  # the driver's tip (shown in the driver app)
    subscribed: bool = False  # Subscribe & Save was switched on for these items
    promo: str = Field(default="", max_length=40)


class PromoCheck(BaseModel):
    code: str = Field(max_length=40)


@router.post("/promo")
def promo_check(req: PromoCheck):
    """Does this code work? Codes stay on the server; the site only learns about one the member typed."""
    code = shop.promo(req.code)
    return {"code": code, "free": True} if code else JSONResponse({"message": "That code isn't valid."}, status_code=404)


def _refusal(req: OrderNew) -> str | None:
    """Why the website can't place this order, as a sentence for the member."""
    cart = [l.model_dump() for l in req.lines]
    if not any(l["id"] in shop.BY_ID for l in cart):
        return "Your cart is empty."
    if req.promo and not shop.promo(req.promo):
        return "That promo code isn't valid."
    if req.promo and req.member not in shop.MEMBERS:
        return "Sign in as a member to use a promo code."
    if not req.promo and not shop.SETTINGS["payments"]["bank_connected"]:
        return "Bank payment isn't available yet, so this order needs a promo code."
    return shop.limit_problem(cart)


@router.post("/orders")
async def orders_add(req: OrderNew):
    """The website saves an order when a member places it, so the team can deliver it (and Onfleet gets its task).
    The price is worked out here; the total the page sends is never trusted. 409 with a message when it's refused."""
    if why := _refusal(req):
        return JSONResponse({"message": why}, status_code=409)
    lines = [l.model_dump() for l in req.lines]
    amounts = shop.order_totals(lines, subscribed=req.subscribed, tip=req.tip, code=req.promo)
    free = amounts["promo"]
    try:
        o = pilot.place({**req.model_dump(), "lines": lines, "source": "web", "amounts": amounts, "promo": free,
                         "total": amounts["total"], "tip": amounts["tip"],
                         # a free order has nothing to pay, so no payment to wait for
                         "payment": None if free else {"status": "awaiting", "channel": "web"}})
    except pilot.Closed as e:  # outside the order hours, or over the day's cap
        return JSONResponse({"message": str(e), "closed": True}, status_code=409)
    if free:
        cart_store.order_done(o["member"], o["id"], o["lines"])
    await delivery.dispatch(o)
    return {"id": o["id"], "total": o["total"], "amounts": amounts}


@router.get("/orders/{oid}")
def orders_get(oid: str):
    """A member's tracking page follows its order's delivery status."""
    o = orders.get(oid)
    if not o:
        return JSONResponse({"message": "No such order."}, status_code=404)
    out = {k: o.get(k) for k in ("id", "member", "status", "driver", "arrived_at", "driver_at", "day", "slot", "address_label", "placed_at", "updated", "history")}
    out["items"] = sum(l["qty"] for l in o.get("lines", []))
    # for the trip report's attached order copy
    out["lines"] = [{"id": l["id"], "qty": l["qty"]} for l in o.get("lines", [])]
    out["address_line"] = o.get("address_line") or ""
    out["total"] = o.get("total") or 0
    out["promo"] = o.get("promo")
    out["tracking"] = (o.get("onfleet") or {}).get("tracking")  # Onfleet's live driver map, once connected
    out["steps"] = o.get("steps") or {}
    out["eta"] = driver.drive_minutes(o)  # None: the page shows the delivery window instead
    out["rating"] = {k: o["rating"].get(k) for k in ("stars", "comment")} if o.get("rating") else None
    pay = o.get("payment")
    out["payment"] = ({k: pay.get(k) for k in ("status", "id", "channel", "account", "method", "processor", "amount", "return_code", "session", "authorized_at")}
                      if pay else None)
    out["trip_report"] = o.get("trip_report")  # filed by the driver app when the delivery is done
    return out


class Rating(BaseModel):
    stars: int = Field(ge=1, le=5)
    comment: str = Field(default="", max_length=500)


@router.post("/orders/{oid}/rating")
def orders_rate(oid: str, req: Rating):
    """The member rates the driver once the order is delivered (one rating per order)."""
    o = orders.get(oid)
    if not o:
        return JSONResponse({"message": "No such order."}, status_code=404)
    if o["status"] != "delivered":
        return JSONResponse({"message": "You can rate your driver once the order is delivered."}, status_code=409)
    if o.get("rating"):
        return JSONResponse({"message": "This delivery is already rated."}, status_code=409)
    o = orders.set_rating(oid, {"stars": req.stars, "comment": req.comment.strip(), "driver": (o.get("driver") or {}).get("id")}) or o
    return {"rating": {k: o["rating"].get(k) for k in ("stars", "comment")}}


class OrderNotify(BaseModel):
    status: Literal["out", "delivered", "canceled"]  # the approved texts (delivery.TEXTED)


@router.post("/orders/{oid}/notify")
async def orders_notify(oid: str, req: OrderNotify, _me: dict = Depends(admin_auth.require("orders.text_member"))):
    """The admin moved a delivery along: Val texts the member about it."""
    o = orders.get(oid)
    if not o:
        return JSONResponse({"message": "No such order."}, status_code=404)
    return await sms_bridge.notify_order(o, req.status)


class AdminCheckout(BaseModel):
    member: str = Field(max_length=40)
    day: str = Field(default="Today", max_length=20)
    slot: str = Field(default="", max_length=40)
    address: str = Field(default="home", max_length=20)
    notify: bool = True


@router.post("/orders/checkout")
async def orders_checkout(req: AdminCheckout, _me: dict = Depends(admin_auth.require("orders.checkout"))):
    """The Val team checks out a member's cart for them from the admin."""
    try:
        return await sms_bridge.admin_checkout(req.member, req.day, req.slot, req.address, req.notify)
    except ValueError as ex:
        return JSONResponse({"message": str(ex)}, status_code=400)
