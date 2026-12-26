"""Placed orders and their delivery, shared through kv so the admin can run deliveries and the
member's tracking page follows along live.

An order is saved when it's placed (website checkout or by text). Its status moves
  confirmed -> packed -> out -> delivered   (or canceled)
as the Val team works it in the admin, which also assigns the driver.
"""
import random
import time
from typing import Any

from app.store import kv
from app.agent import shop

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
        oid = f"VL-{random.randint(20600, 99999)}"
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
        "tip": round(float(order.get("tip") or 0), 2),
        "status": "confirmed",
        "driver": None,
        "updated": now,
        "history": [{"status": "confirmed", "at": now}],
    }
    if order.get("promo"):
        o["promo"] = order["promo"]  # the code that made it free
    if order.get("amounts"):
        o["amounts"] = order["amounts"]  # how the total was worked out (shop.order_totals)
    if order.get("payment"):
        o["payment"] = order["payment"]  # eZePay: {"status": "awaiting" | "authorized" | "settled" | "returned", ...}
    orders = [x for x in all_orders() if x["id"] != o["id"]]
    orders.insert(0, o)
    kv.put(KEY, orders[:MAX], TTL_S)
    return o


def update(oid: str, *, status: str | None = None, driver: dict | None = None, set_driver: bool = False) -> dict[str, Any] | None:
    """The team moves an order along or assigns its driver. The tracking page follows within seconds."""
    orders = all_orders()
    o = next((x for x in orders if x["id"] == oid), None)
    if not o:
        return None
    now = time.time()
    if set_driver:
        if (o.get("driver") or {}).get("id") != (driver or {}).get("id"):
            o["driver_at"] = now if driver else None  # when this driver took the order (tracking page timeline)
            o["steps"], o["arrived_at"] = {}, None  # the new driver starts from the beginning
        o["driver"] = driver
    if status and status != o["status"]:
        o["status"] = status
        o["history"] = [*(o.get("history") or []), {"status": status, "at": now}]
    o["updated"] = now
    kv.put(KEY, orders, TTL_S)
    return o


def mark(oid: str, step: str, extra: dict[str, Any] | None = None) -> dict[str, Any] | None:
    """A driver step that isn't a status change (accepted, at the store, arrived at the door, ID checked).
    Saved as steps[step] = time; "arrived" also sets arrived_at for the tracking page."""
    orders = all_orders()
    o = next((x for x in orders if x["id"] == oid), None)
    if not o:
        return None
    now = time.time()
    o["steps"] = {**(o.get("steps") or {}), step: now}
    if step == "arrived":
        o["arrived_at"] = now
    if extra:
        o.update(extra)
    o["updated"] = now
    kv.put(KEY, orders, TTL_S)
    return o


def note_text(oid: str, text: dict[str, Any]) -> dict[str, Any] | None:
    """Record a delivery text on its order (sent or not), so the board shows whether the member was told."""
    orders = all_orders()
    o = next((x for x in orders if x["id"] == oid), None)
    if not o:
        return None
    o["texts"] = [*(o.get("texts") or []), {**text, "at": time.time()}][-10:]
    kv.put(KEY, orders, TTL_S)
    return o


def set_onfleet(oid: str, info: dict[str, Any] | None) -> dict[str, Any] | None:
    """Link an order to its Onfleet task ({task, short, tracking}), or record why it couldn't be sent ({error})."""
    orders = all_orders()
    o = next((x for x in orders if x["id"] == oid), None)
    if not o:
        return None
    o["onfleet"] = info
    kv.put(KEY, orders, TTL_S)
    return o


def by_task(task_id: str) -> dict[str, Any] | None:
    """The order an Onfleet task belongs to."""
    return next((o for o in all_orders() if (o.get("onfleet") or {}).get("task") == task_id), None)


def set_trip(oid: str, report: dict[str, Any]) -> dict[str, Any] | None:
    """File the delivery's trip report on its order. Filed once: a report already on file is kept."""
    orders = all_orders()
    o = next((x for x in orders if x["id"] == oid), None)
    if not o:
        return None
    if not o.get("trip_report"):
        o["trip_report"] = report
        kv.put(KEY, orders, TTL_S)
    return o


def set_payment(oid: str, info: dict[str, Any]) -> dict[str, Any] | None:
    """eZePay's payment state for the order (awaiting, authorized, settled, returned)."""
    orders = all_orders()
    o = next((x for x in orders if x["id"] == oid), None)
    if not o:
        return None
    o["payment"] = info
    o["updated"] = time.time()
    kv.put(KEY, orders, TTL_S)
    return o


def set_rating(oid: str, rating: dict[str, Any]) -> dict[str, Any] | None:
    """The member's rating of the driver ({stars, comment, driver}). Saved once: the first one is kept."""
    orders = all_orders()
    o = next((x for x in orders if x["id"] == oid), None)
    if not o:
        return None
    if not o.get("rating"):
        o["rating"] = {**rating, "at": time.time()}
        kv.put(KEY, orders, TTL_S)
    return o


def sole_stop(o: dict[str, Any]) -> bool:
    """This is the only order its driver has on the road. Otherwise the drive time to this member isn't
    known, and the tracking page shows the delivery window instead of minutes (never the other stops)."""
    did = (o.get("driver") or {}).get("id")
    return not did or not any(x["id"] != o["id"] and x["status"] == "out" and (x.get("driver") or {}).get("id") == did for x in all_orders())


def payable(o: dict[str, Any]) -> bool:
    """May go to a driver: paid through eZePay (authorized or settled), or from before payments existed."""
    pay = o.get("payment")
    return not pay or pay.get("status") in ("authorized", "settled")
