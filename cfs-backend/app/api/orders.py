"""Placed orders: saved by the website, followed by the tracking page, checked out by the team."""
from typing import Literal

from fastapi import APIRouter
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.agent.turn import CartLine
from app.channels import sms_bridge
from app.store import orders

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


@router.post("/orders")
def orders_add(req: OrderNew):
    """The website saves an order when a member places it, so the team can deliver it."""
    o = orders.add({**req.model_dump(), "lines": [l.model_dump() for l in req.lines], "source": "web"})
    return {"id": o["id"]}


@router.get("/orders/{oid}")
def orders_get(oid: str):
    """A member's tracking page follows its order's delivery status."""
    o = orders.get(oid)
    if not o:
        return JSONResponse({"message": "No such order."}, status_code=404)
    return {k: o[k] for k in ("id", "status", "driver", "day", "slot", "address_label", "updated", "history")}


class OrderNotify(BaseModel):
    status: Literal["packed", "out", "delivered", "canceled"]


@router.post("/orders/{oid}/notify")
async def orders_notify(oid: str, req: OrderNotify):
    """The admin moved a delivery along: Nora texts the member about it."""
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
async def orders_checkout(req: AdminCheckout):
    """The Club team checks out a member's cart for them from the admin."""
    try:
        return await sms_bridge.admin_checkout(req.member, req.day, req.slot, req.address, req.notify)
    except ValueError as ex:
        return JSONResponse({"message": str(ex)}, status_code=400)
