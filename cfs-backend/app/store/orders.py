"""Placed orders and their delivery, shared through kv so the admin can run deliveries and the
member's tracking page follows along live.

Each order is its own record, so two people working on different orders (or the same one) never undo each
other's change. An order is saved when it's placed (website checkout or by text). Its status moves
  confirmed -> packed -> out -> delivered   (or canceled)
as the Val team works it in the admin, which also assigns the driver.
"""
import hmac
import re
import secrets
import time
from typing import Any

from app.store import kv
from app.agent import shop

KEY, INDEX, MEMBER = "club:order:", "club:orders:index", "club:orders:of:"
OLD = "club:orders"  # every order used to be one list here
MAX = 300  # how many of the newest orders the boards read; older ones stay on file (trip reports are kept two years)
STATUSES = ("confirmed", "packed", "out", "delivered", "canceled")
_moved = [False]


def _move_old() -> None:
    """Once: give each order in the old single list its own record. The list is kept, under another name."""
    if _moved[0]:
        return
    if old := kv.fetch(OLD):
        with kv.lock(OLD):
            for o in reversed(kv.fetch(OLD) or []):  # oldest first, so the newest ends up first
                kv.create({KEY + o["id"]: o}, {INDEX: o["id"], **({MEMBER + o["member"]: o["id"]} if o.get("member") else {})})
            kv.save(OLD + ":before-2026-12", old)
            kv.delete(OLD)
    _moved[0] = True


def all_orders() -> list[dict[str, Any]]:
    """The newest orders, newest first. A store error is raised, never read as "no orders"."""
    _move_old()
    return [o for o in kv.fetch_all([KEY + i for i in kv.ids(INDEX, MAX)]) if o]


def of(mid: str, limit: int = 50) -> list[dict[str, Any]]:
    """One customer's orders, newest first."""
    _move_old()
    return [o for o in kv.fetch_all([KEY + i for i in kv.ids(MEMBER + mid, limit)]) if o]


def get(oid: str) -> dict[str, Any] | None:
    _move_old()
    return kv.fetch(KEY + oid) if re.fullmatch(r"[\w-]{1,20}", oid or "") else None


def add(order: dict[str, Any]) -> dict[str, Any]:
    """Save a placed order. Its number is made here, never by the page. Only known products are kept; money is as charged."""
    lines = [{"id": l["id"], "qty": int(l["qty"])} for l in order.get("lines", []) if l.get("id") in shop.BY_ID and int(l.get("qty", 0)) > 0]
    now = time.time()
    o = {
        "id": "",
        "key": secrets.token_urlsafe(12),  # opens the tracking page from a texted link; never shown to anyone else
        "member": order.get("member"),
        "customer": order.get("customer") or {},  # their name when they ordered: {"first", "last"}
        "source": order.get("source", "web"),
        "placed_at": now,
        "day": order.get("day") or "Today",
        "slot": order.get("slot") or "",
        "address_label": order.get("address_label") or "",
        "address_line": order.get("address_line") or "",
        "address_at": order.get("address_at"),  # [lng, lat] when it's known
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
    _move_old()
    for _ in range(200):
        o["id"] = f"VL-{secrets.randbelow(79400) + 20600}"
        if kv.create({KEY + o["id"]: o}, {INDEX: o["id"], **({MEMBER + o["member"]: o["id"]} if o["member"] else {})}):
            return o
    raise kv.Unavailable("no free order number")


def _change(oid: str, edit) -> dict[str, Any] | None:
    """Change one order. `edit` alters it in place; two changes at the same moment both count."""
    def apply(o: dict | None) -> dict | None:
        if o is not None:
            edit(o)
        return o

    return kv.change(KEY + oid, apply) if get(oid) else None


def update(oid: str, *, status: str | None = None, driver: dict | None = None, set_driver: bool = False, route: dict | None = None) -> dict[str, Any] | None:
    """The team moves an order along or assigns its driver. The tracking page follows within seconds."""
    now = time.time()

    def edit(o: dict) -> None:
        if set_driver:
            if (o.get("driver") or {}).get("id") != (driver or {}).get("id"):
                o["driver_at"] = now if driver else None  # when this driver took the order (tracking page timeline)
                o["steps"], o["arrived_at"] = {}, None  # the new driver starts from the beginning
                o.pop("route", None)  # and it isn't part of the old one's route
            o["driver"] = driver
            if route:
                o["route"] = route  # with the driver, so they never see it as a lone order first
        if status and status != o["status"]:
            o["status"] = status
            o["history"] = [*(o.get("history") or []), {"status": status, "at": now}]
        o["updated"] = now

    return _change(oid, edit)


def mark(oid: str, step: str, extra: dict[str, Any] | None = None) -> dict[str, Any] | None:
    """A driver step that isn't a status change (accepted, at the store, arrived at the door, ID checked).
    Saved as steps[step] = time; "arrived" also sets arrived_at for the tracking page."""
    now = time.time()

    def edit(o: dict) -> None:
        o["steps"] = {**(o.get("steps") or {}), step: now}
        if step == "arrived":
            o["arrived_at"] = now
        o.update(extra or {})
        o["updated"] = now

    return _change(oid, edit)


def note_text(oid: str, text: dict[str, Any]) -> dict[str, Any] | None:
    """Record a delivery text on its order (sent or not), so the board shows whether the member was told."""
    entry = {**text, "at": time.time()}
    return _change(oid, lambda o: o.update(texts=[*(o.get("texts") or []), entry][-10:]))


def set_onfleet(oid: str, info: dict[str, Any] | None) -> dict[str, Any] | None:
    """Link an order to its Onfleet task ({task, short, tracking}), or record why it couldn't be sent ({error})."""
    return _change(oid, lambda o: o.update(onfleet=info))


def by_task(task_id: str) -> dict[str, Any] | None:
    """The order an Onfleet task belongs to."""
    return next((o for o in all_orders() if (o.get("onfleet") or {}).get("task") == task_id), None)


def set_route(oid: str, route: dict[str, Any]) -> dict[str, Any] | None:
    """Its place on a route the team sent ({id, n, of, between}); see channels/routes.py."""
    return _change(oid, lambda o: o.update(route=route))


def set_spot(oid: str, at: list[float]) -> dict[str, Any] | None:
    """Where the address is, when the order came without it."""
    return _change(oid, lambda o: o.update(address_at=o.get("address_at") or at))


def set_trip(oid: str, report: dict[str, Any]) -> dict[str, Any] | None:
    """File the delivery's trip report on its order. Filed once: a report already on file is kept."""
    return _change(oid, lambda o: o.update(trip_report=o.get("trip_report") or report))


def set_payment(oid: str, info: dict[str, Any]) -> dict[str, Any] | None:
    """eZePay's payment state for the order (awaiting, authorized, settled, returned)."""
    return _change(oid, lambda o: o.update(payment=info, updated=time.time()))


def set_rating(oid: str, rating: dict[str, Any]) -> dict[str, Any] | None:
    """The member's rating of the driver ({stars, comment, driver}). Saved once: the first one is kept."""
    entry = {**rating, "at": time.time()}
    return _change(oid, lambda o: o.update(rating=o.get("rating") or entry))


def sole_stop(o: dict[str, Any]) -> bool:
    """This is the only order its driver has on the road. Otherwise the drive time to this member isn't
    known, and the tracking page shows the delivery window instead of minutes (never the other stops)."""
    did = (o.get("driver") or {}).get("id")
    return not did or not any(x["id"] != o["id"] and x["status"] == "out" and (x.get("driver") or {}).get("id") == did for x in all_orders())


def may_see(o: dict[str, Any], account: dict[str, Any] | None, key: str = "") -> bool:
    """The customer who placed it, or someone holding the link that was texted to them."""
    return bool(account and o.get("member") == account["id"]) or bool(o.get("key") and hmac.compare_digest(o["key"].encode(), key.encode()))


def payable(o: dict[str, Any]) -> bool:
    """May go to a driver: paid through eZePay (authorized or settled), or from before payments existed."""
    pay = o.get("payment")
    return not pay or pay.get("status") in ("authorized", "settled")
