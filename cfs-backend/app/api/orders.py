"""Placed orders: saved by the website, followed by the tracking page, checked out by the team."""
from typing import Literal

from fastapi import APIRouter, Depends, Header
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.agent import shop
from app.agent.turn import CartLine
from app.api import driver
from app.channels import driver_push, ordering, routes, sms_bridge
from app.core import admin_auth, member_auth, trip_report
from app.store import admins, messages, orders

router = APIRouter()


class OrderNew(BaseModel):
    key: str = Field(default="", max_length=60)  # the checkout's own mark for this order, so sending it twice places it once
    day: str = Field(default="Today", max_length=20)
    slot: str = Field(default="", max_length=40)
    address_label: str = Field(default="", max_length=40)
    address_line: str = Field(min_length=5, max_length=200)
    lines: list[CartLine] = Field(default_factory=list, max_length=60)
    tip: float = Field(default=0, ge=0, le=1000)  # the driver's tip (shown in the driver app)
    subscribed: bool = False  # Subscribe & Save was switched on for these items
    promo: str = Field(default="", max_length=40)
    shown: float | None = None  # the total the page showed, so nobody is charged a price they haven't seen


class PromoCheck(BaseModel):
    code: str = Field(max_length=40)


@router.post("/promo")
def promo_check(req: PromoCheck):
    """Does this code work? Codes stay on the server; the site only learns about one the member typed."""
    code = shop.promo(req.code)
    return {"code": code, "pct": shop.promo_pct(code), "free": shop.promo_pct(code) == 100} if code else JSONResponse({"message": "That code isn't valid."}, status_code=404)


@router.post("/orders")
async def orders_add(req: OrderNew, me: dict = Depends(member_auth.signed_in)):
    """The website places a signed-in member's order. Who it's for, its number and its price are all worked out
    here; nothing the page says about them is used. 409 with a message when it's refused."""
    lines = [l.model_dump() for l in req.lines]
    known = next((x for x in me["addresses"] if x["line"] == req.address_line), None)
    try:
        o = await ordering.place(me, lines, source="web", day=req.day, slot=req.slot, code=req.promo, tip=req.tip, subscribed=req.subscribed, key=req.key, shown=req.shown,
                                 address=known or {"label": req.address_label or req.address_line.split(",")[0][:40], "line": req.address_line})
    except ordering.Refused as e:
        return JSONResponse({"message": str(e), "closed": e.closed}, status_code=409)
    return {"id": o["id"], "total": o["total"], "amounts": o["amounts"]}


def _seen(oid: str, me: dict | None, k: str, admin: str = "") -> dict | None:
    o = orders.get(oid)
    if not o:
        return None
    return o if orders.may_see(o, me, k) or (admin and admins.can(admin_auth.who(admin), "trips.view")) else None


NOT_YOURS = JSONResponse({"message": "No such order."}, status_code=404)  # the same answer whether or not the number exists


@router.get("/orders/{oid}")
def orders_get(oid: str, k: str = "", me: dict | None = Depends(member_auth.maybe), x_admin_session: str = Header(default="")):
    """The tracking page follows its order. Only for the member who placed it, whoever has the texted link
    (k), or the team."""
    o = _seen(oid, me, k, x_admin_session)
    if not o:
        return NOT_YOURS
    out = {k: o.get(k) for k in ("id", "status", "driver", "arrived_at", "driver_at", "day", "slot", "address_label", "placed_at", "updated", "history", "source")}
    out["items"] = sum(l["qty"] for l in o.get("lines", []))
    # for the trip report's attached order copy
    out["lines"] = [{"id": l["id"], "qty": l["qty"]} for l in o.get("lines", [])]
    out["address_line"] = o.get("address_line") or ""
    out["address_at"] = o.get("address_at")
    out["total"], out["tip"] = o.get("total") or 0, o.get("tip") or 0
    out["promo"] = o.get("promo")
    out["tracking"] = None  # Onfleet's map follows drivers in Onfleet's own app, and ours use Val Driver
    out["steps"] = o.get("steps") or {}
    out["eta"] = driver.drive_minutes(o)  # None: the page shows the delivery window instead
    if between := routes.between(o):  # on a route: a range that narrows, never minutes
        out["between"], out["eta"] = between, None
    out["rating"] = {k: o["rating"].get(k) for k in ("stars", "comment")} if o.get("rating") else None
    pay = o.get("payment")
    out["payment"] = ({k: pay.get(k) for k in ("status", "id", "channel", "account", "method", "processor", "amount", "return_code", "session", "authorized_at")}
                      if pay else None)
    # The filed record holds their date of birth, so the texted link alone doesn't show it: they sign in.
    rec = trip_report.current(o)
    out["trip_report"] = rec if rec and _seen(oid, me, "", x_admin_session) else None
    out["trip_filed"] = {"number": rec["number"], "filed_at": rec["filed_at"]} if rec else None
    return out


class Rating(BaseModel):
    stars: int = Field(ge=1, le=5)
    comment: str = Field(default="", max_length=500)


@router.post("/orders/{oid}/rating")
def orders_rate(oid: str, req: Rating, k: str = "", me: dict | None = Depends(member_auth.maybe)):
    """The member rates the driver once the order is delivered (one rating per order)."""
    o = _seen(oid, me, k)
    if not o:
        return NOT_YOURS
    if o["status"] != "delivered":
        return JSONResponse({"message": "You can rate your driver once the order is delivered."}, status_code=409)
    if o.get("rating"):
        return JSONResponse({"message": "This delivery is already rated."}, status_code=409)
    o = orders.set_rating(oid, {"stars": req.stars, "comment": req.comment.strip(), "driver": (o.get("driver") or {}).get("id")}) or o
    return {"rating": {k: o["rating"].get(k) for k in ("stars", "comment")}}


@router.get("/orders/{oid}/messages")
def orders_messages(oid: str, k: str = "", me: dict | None = Depends(member_auth.maybe), x_admin_session: str = Header(default="")):
    """The conversation with the driver, on the order page. The team can read it but not write in it."""
    mine = _seen(oid, me, k)
    o = mine or _seen(oid, me, k, x_admin_session)
    if not o:
        return NOT_YOURS
    return {"messages": messages.read(oid, "member" if mine else None), "open": bool(mine) and messages.is_open(o)}


@router.post("/orders/{oid}/messages")
def orders_message(oid: str, req: driver.Message, k: str = "", me: dict | None = Depends(member_auth.maybe)):
    """The member writes to their driver, who sees it in the driver app."""
    o = _seen(oid, me, k)
    if not o:
        return NOT_YOURS
    try:
        _, new = messages.send(o, "member", (o.get("customer") or {}).get("first") or "Member", req.text, req.key)
    except messages.Refused as e:
        return JSONResponse({"message": str(e)}, status_code=409)
    if new and not messages.watching(oid, "driver"):
        driver_push.message(o)
    return {"messages": messages.read(oid, "member"), "open": True}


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
    address: str = Field(default="", max_length=40)  # one of their saved addresses; empty is their usual one
    address_line: str = Field(default="", max_length=200)  # or one they gave on the phone
    promo: str = Field(default="", max_length=40)
    notify: bool = True


@router.post("/orders/checkout")
async def orders_checkout(req: AdminCheckout, _me: dict = Depends(admin_auth.require("orders.checkout"))):
    """The Val team checks out a member's cart for them from the admin."""
    try:
        return await sms_bridge.admin_checkout(req.member, req.day, req.slot, req.address, req.address_line, req.promo, req.notify)
    except ValueError as ex:
        return JSONResponse({"message": str(ex)}, status_code=400)
