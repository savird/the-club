"""The Club team's console (the shop's /admin pages).

The shop checks the admin's sign-in (a signed cookie, cfs-frontend/src/lib/admin/auth.ts) and only
then calls these, the same way it calls everything else here (x-nora-secret when hosted).
"""
import asyncio
import time
from typing import Literal

from fastapi import APIRouter
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.agent import shop
from app.channels import delivery, onfleet
from app.core import config
from app.store import call_log, cart_store, kv, orders

router = APIRouter(prefix="/admin")

COMPLIANCE = config.load("compliance.json")


def drivers() -> list[dict]:
    """The delivery team the admin can assign: the Onfleet drivers when Onfleet is connected,
    otherwise a demo roster from the fictional names and fleet."""
    if onfleet.ENABLED:
        return onfleet.drivers()
    first, last, fleet = COMPLIANCE["drivers"]["first"], COMPLIANCE["drivers"]["last"], COMPLIANCE["fleet"]
    out = []
    for i, name in enumerate(first[:6]):
        v = fleet[i % len(fleet)]
        out.append({"id": f"d{i + 1}", "name": f"{name} {last[i]}", "vehicle": f"{v['color']} {v['make']} {v['model']}", "plate": v["plate"]})
    return out


@router.get("/overview")
def overview():
    """Everything the dashboard shows: each member with their live cart, the call log, the orders."""
    members = [{**{k: v for k, v in m.items() if k != "password"}, "cart": cart_store.since(mid, 0)} for mid, m in shop.MEMBERS.items()]
    return {
        "at": int(time.time() * 1000),
        "members": members,
        "calls": call_log.all_calls(),
        "orders": orders.all_orders(),
        "drivers": drivers(),
        "shared": kv.SHARED,  # False: carts and orders live in this process only (no Upstash)
        "onfleet": onfleet.ENABLED,
    }


class CartChange(BaseModel):
    member: str = Field(max_length=40)
    op: Literal["add", "set", "remove"]
    id: str = Field(max_length=40)
    qty: int = 1


@router.post("/cart")
def change_cart(req: CartChange):
    """The team changes a member's cart; the member's open site shows a "From the Club team" card."""
    if req.member not in shop.MEMBERS:
        return JSONResponse({"message": "Bad request."}, status_code=400)
    if req.id not in shop.BY_ID:
        return JSONResponse({"message": "No such product."}, status_code=400)
    qty = max(0, min(50, req.qty)) or (1 if req.op == "add" else 0)
    op = "remove" if req.op == "set" and qty <= 0 else req.op
    cart_store.apply(req.member, op, req.id, qty, source="admin")
    return {"ok": True, "cart": cart_store.since(req.member, 0)}


class OrderChange(BaseModel):
    status: Literal["confirmed", "packed", "out", "delivered", "canceled"] | None = None
    driver: str | None = Field(default=None, max_length=40)  # null unassigns; leave it out to keep the driver
    notify: bool = True


@router.patch("/orders/{oid}")
async def change_order(oid: str, req: OrderChange):
    """Move a delivery along (confirmed, packed, out, delivered, or canceled) and assign its driver.
    Nora texts the member about each step unless the team turns that off for this change."""
    set_driver = "driver" in req.model_fields_set
    driver = None
    if set_driver and req.driver is not None:
        driver = next((d for d in drivers() if d["id"] == req.driver), None)
        if driver is None:
            return JSONResponse({"message": "Unknown driver."}, status_code=400)
    current = orders.get(oid)
    if not current:
        return JSONResponse({"message": "No such order."}, status_code=404)
    task = (current.get("onfleet") or {}).get("task")
    if task and set_driver:
        # Onfleet first: if it refuses, nothing changes here either
        try:
            await asyncio.to_thread(onfleet.assign, task, driver["id"] if driver else None)
        except onfleet.OnfleetError as e:
            return JSONResponse({"message": f"Couldn't assign the driver in Onfleet. {e}"}, status_code=502)
    o = await delivery.move(oid, status=req.status, driver=driver, set_driver=set_driver, notify=req.notify)
    if task and req.status == "canceled":
        try:
            await asyncio.to_thread(onfleet.delete_task, task)
            o = orders.set_onfleet(oid, None) or o
        except onfleet.OnfleetError as e:  # e.g. the driver already started it; the team sorts it out in Onfleet
            o = orders.set_onfleet(oid, {**(o.get("onfleet") or {}), "error": f"Couldn't cancel in Onfleet. {e}"}) or o
    return {"ok": True, "order": o}
