"""Moving a delivery along, wherever the change comes from: the admin's Deliveries board, or a
driver in the Onfleet app (through Onfleet's webhooks). Nora texts the member either way."""
import asyncio
import logging
from typing import Any

from app.agent import shop
from app.channels import onfleet, sms_bridge
from app.store import orders

log = logging.getLogger("nora")

TEXTED = ("packed", "out", "delivered", "canceled")  # the steps Nora texts the member about


def _items(o: dict) -> list[str]:
    return [f"{l['qty']} x {shop.BY_ID[l['id']]['name']}" for l in o.get("lines", []) if l["id"] in shop.BY_ID]


async def dispatch(o: dict[str, Any]) -> dict[str, Any]:
    """A new order: create its Onfleet task. Never blocks the order; a failure is recorded on it."""
    if not onfleet.ENABLED:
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
    if status and status != before and status in TEXTED and notify:
        t = await sms_bridge.notify_order(o, status)
        texted = {"status": status, "sent": bool(t.get("sent"))}
        texted.update({"text": t.get("text")} if t.get("sent") else {"reason": t.get("reason") or "Nora couldn't send the text."})
        o = orders.note_text(oid, texted) or o
    return o
