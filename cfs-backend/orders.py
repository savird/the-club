"""Placed orders and their delivery, shared through kv so the admin can run deliveries and the
member's tracking page follows along live.

An order is saved when it's placed (website checkout or by text). Its status moves
  confirmed -> packed -> out -> delivered   (or canceled)
as the Club team works it in the admin, which also assigns the driver.
"""
import random
import time
from typing import Any

import kv
import shop

KEY = "club:orders"
MAX = 300
TTL_S = 60 * 60 * 24 * 60
STATUSES = ("confirmed", "packed", "out", "delivered", "canceled")


def all_orders() -> list[dict[str, Any]]:
    return kv.get(KEY) or []


def get(oid: str) -> dict[str, Any] | None:
    return next((o for o in all_orders() if o["id"] == oid), None)


def new_id() -> str:
    taken = {o["id"] for o in all_orders()}
    while True:
        oid = f"CL-{random.randint(20600, 99999)}"
        if oid not in taken:
            return oid


def add(order: dict[str, Any]) -> dict[str, Any]:
    """Save a placed order. Only known products and members are kept; money is as charged."""
    lines = [{"id": l["id"], "qty": int(l["qty"])} for l in order.get("lines", []) if l.get("id") in shop.BY_ID and int(l.get("qty", 0)) > 0]
    now = time.time()
    o = {
        "id": order.get("id") or new_id(),
        "member": order.get("member") if order.get("member") in shop.MEMBERS else None,
        "source": order.get("source", "web"),
        "placed_at": now,
        "day": order.get("day") or "Today",
        "slot": order.get("slot") or "",
        "address_label": order.get("address_label") or "",
        "address_line": order.get("address_line") or "",
        "lines": lines,
        "total": round(float(order.get("total") or 0), 2),
        "status": "confirmed",
        "driver": None,
        "updated": now,
        "history": [{"status": "confirmed", "at": now}],
    }
    orders = [x for x in all_orders() if x["id"] != o["id"]]
    orders.insert(0, o)
    kv.put(KEY, orders[:MAX], TTL_S)
    return o
