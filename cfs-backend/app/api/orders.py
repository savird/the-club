"""Placed orders: saved by the website, followed by the tracking page, checked out by the team."""
from typing import Literal

from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.agent.turn import CartLine
from app.channels import delivery, sms_bridge
from app.core import admin_auth
from app.store import orders, pilot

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


@router.post("/orders")
async def orders_add(req: OrderNew):
    """The website saves an order when a member places it, so the team can deliver it (and Onfleet gets its task)."""
    try:
        o = pilot.place({**req.model_dump(), "lines": [l.model_dump() for l in req.lines], "source": "web",
                         "payment": {"status": "awaiting", "channel": "web"}})  # paid on the eZePay page next
    except pilot.Closed as e:  # outside the order hours, or over the day's cap
        return JSONResponse({"message": str(e), "closed": True}, status_code=409)
    await delivery.dispatch(o)
    return {"id": o["id"]}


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
    out["tracking"] = (o.get("onfleet") or {}).get("tracking")  # Onfleet's live driver map, once connected
    out["steps"] = o.get("steps") or {}
    pay = o.get("payment")
    out["payment"] = ({k: pay.get(k) for k in ("status", "id", "channel", "account", "method", "processor", "amount", "return_code", "session", "authorized_at")}
                      if pay else None)
    out["trip_report"] = o.get("trip_report")  # filed by the driver app when the delivery is done
    return out


class OrderNotify(BaseModel):
    status: Literal["packed", "out", "delivered", "canceled"]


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
