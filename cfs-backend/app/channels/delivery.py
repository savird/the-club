"""Moving a delivery along, wherever the change comes from: the admin's Deliveries board, or a
driver in the Onfleet app (through Onfleet's webhooks). Val texts the member either way."""
import asyncio
import logging
from typing import Any

from app.agent import shop
from app.channels import onfleet, sms_bridge
from app.store import cart_store, orders

log = logging.getLogger("val")

# The steps Val texts the member about, as approved 2026-12-26. Packed and driver assigned show on the
# tracking page only.
TEXTED = ("out", "delivered", "canceled")


def _items(o: dict) -> list[str]:
    return [f"{l['qty']} x {shop.BY_ID[l['id']]['name']}" for l in o.get("lines", []) if l["id"] in shop.BY_ID]


async def dispatch(o: dict[str, Any]) -> dict[str, Any]:
    """A paid order: create its Onfleet task. Never blocks the order; a failure is recorded on it.
    An order waiting on its eZePay payment isn't sent yet; the payment's postback sends it."""
    if not onfleet.ENABLED or not orders.payable(o) or (o.get("onfleet") or {}).get("task"):
        return o
    try:
        info = await asyncio.to_thread(onfleet.create_task, o, shop.MEMBERS.get(o.get("member") or ""), _items(o))
    except Exception as e:
        log.warning("onfleet task for %s: %s", o["id"], e)
        info = {"error": str(e)[:200]}
    return orders.set_onfleet(o["id"], info) or o


async def move(oid: str, *, status: str | None = None, driver: dict | None = None, set_driver: bool = False,
               notify: bool = True) -> dict[str, Any] | None:
    """Change an order's status and/or driver, then text the member about a new status."""
    before = (orders.get(oid) or {}).get("status")
    o = orders.update(oid, status=status, driver=driver, set_driver=set_driver)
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
