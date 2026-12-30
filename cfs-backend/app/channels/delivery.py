"""Moving a delivery along, wherever the change comes from: the admin's Deliveries board or the driver app.
Val texts the member either way, and Onfleet is kept up to date for the office."""
import asyncio
import logging
from typing import Any

from app.agent import shop
from app.channels import driver_push, onfleet, sms_bridge
from app.core import stops
from app.store import accounts, cart_store, drivers, orders

log = logging.getLogger("val")

# The steps Val texts the member about, as approved 2026-12-26. Packed and driver assigned show on the
# tracking page only.
TEXTED = ("out", "delivered", "canceled")


def _items(o: dict) -> list[str]:
    return [f"{l['qty']} x {shop.BY_ID[l['id']]['name']}" for l in o.get("lines", []) if l["id"] in shop.BY_ID]


async def dispatch(o: dict[str, Any]) -> dict[str, Any]:
    """A paid order: create its Onfleet task. Never blocks the order; a failure is recorded on it.
    An order waiting on its eZePay payment isn't sent yet; the payment's postback sends it."""
    await asyncio.to_thread(driver_push.offer, o)
    if not onfleet.ENABLED or not orders.payable(o) or o["status"] in ("delivered", "canceled") or (o.get("onfleet") or {}).get("task"):
        return o
    try:
        info = await asyncio.to_thread(onfleet.create_task, o, accounts.get(o.get("member")), _items(o))
    except Exception as e:
        log.warning("onfleet task for %s: %s", o["id"], e)
        info = {"error": str(e)[:200]}
    return orders.set_onfleet(o["id"], info) or o


def open_task(o: dict[str, Any]) -> str | None:
    """The order's Onfleet task, if it has one that isn't finished."""
    t = o.get("onfleet") or {}
    return t.get("task") if not t.get("closed") else None


async def close_task(oid: str, success: bool, notes: str) -> dict[str, Any] | None:
    """The order is finished here, so finish it in Onfleet. A failure is noted on the order and stops nothing."""
    o = orders.get(oid)
    if not onfleet.ENABLED or not o or not (task := open_task(o)):
        return o
    try:
        how = await asyncio.to_thread(onfleet.finish, task, success, notes)
    except Exception as e:
        log.warning("onfleet finish %s: %s", oid, e)
        return orders.set_onfleet(oid, {**o["onfleet"], "error": f"Still open in Onfleet. {e}"[:200]})
    info = {k: v for k, v in o["onfleet"].items() if k != "error"}
    return orders.set_onfleet(oid, {**info, "closed": how})


async def send_order(did: str) -> None:
    """Put the driver's stops in the same order in Onfleet as in the driver app. Never blocks a delivery."""
    if not onfleet.ENABLED or not (worker := drivers.worker(did)):
        return
    mine = [o for o in orders.all_orders() if (o.get("driver") or {}).get("id") == did]
    tasks = [t for o in stops.plan(mine, loading_first=False) if (t := open_task(o))]
    if len(tasks) < 2:
        return
    try:
        await asyncio.to_thread(onfleet.set_order, worker, tasks)
    except Exception as e:
        log.warning("onfleet stop order for %s: %s", did, e)


async def move(oid: str, *, status: str | None = None, driver: dict | None = None, set_driver: bool = False,
               notify: bool = True, route: dict | None = None) -> dict[str, Any] | None:
    """Change an order's status and/or driver, then text the member about a new status."""
    before = (orders.get(oid) or {}).get("status")
    o = orders.update(oid, status=status, driver=driver, set_driver=set_driver, route=route)
    if not o:
        return None
    if status == "delivered" and before != "delivered":
        # delivered: anything from this order still in the member's bag comes out (once; newer items stay)
        cart_store.order_done(o.get("member"), oid, o.get("lines") or [])
    if status and status != before and status in TEXTED and notify:
        t = await sms_bridge.notify_order(o, status)
        texted = {"status": status, "sent": bool(t.get("sent"))}
        texted.update({"text": t.get("text")} if t.get("sent") else {"reason": t.get("reason") or "Val couldn't send the text."})
        o = orders.note_text(oid, texted) or o
    return o
