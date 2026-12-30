"""The pilot, as an owner sets it on the dashboard (/admin/pilot): who may join, one order each, whether orders wait
for the team's routes, whether membership is free, and where drivers pick up. Order hours and the daily cap are in
pilot.py. With `on` off, the list, the one-order rule and the wait don't apply; the rest always does.

The numbers belong to real people: only owners read them, and they never go to the website, a log or this repo.
"""
import datetime as dt
import logging
import time
from typing import Any

from app.store import accounts, kv, orders
from app.store.admins import phone10

log = logging.getLogger("val.pilot")

KEY = "club:pilot-rules"
JOINED = "club:pilot-joined"  # ids of the accounts made from the list, oldest first
PHOENIX = dt.timezone(dt.timedelta(hours=-7))
MOST = 500  # numbers on the list
CLOSED = "Val is invite only during our pilot. Check back soon."
ONE_EACH = "You've already placed your order for today. The pilot is one order each."
DEFAULTS: dict[str, Any] = {
    "on": False,
    "numbers": [],  # 10 digits each
    "max_members": 10,  # new accounts from the list; accounts from before don't count
    "one_order": True,  # one order each a day; a canceled one doesn't count
    "hold": True,  # drivers aren't offered orders: they wait for the team to send routes
    "free_membership": True,
    "closed_message": CLOSED,
    "pickup": {"name": "Sol Flower University", "address": "2424 W University Dr, Tempe, AZ 85281", "location": [-111.97495, 33.42262]},  # [lng, lat]
    "license": {"name": "", "number": ""},  # the dispensary's, for trip reports; empty until an owner fills it in
    "agents": {},  # driver id: facility agent license number
}


def settings() -> dict[str, Any]:
    """A store error is raised, so nobody gets past a rule that couldn't be read."""
    return {**DEFAULTS, **(kv.fetch(KEY) or {})}


def _known() -> dict[str, Any]:
    """For what must keep working when the store can't be read: the pickup spot and what the website shows."""
    try:
        return settings()
    except Exception as e:
        log.warning("pilot rules unreadable: %s", type(e).__name__)
        return DEFAULTS


def save(changes: dict[str, Any]) -> dict[str, Any]:
    """Change some of the settings. Raises ValueError, with the words for the owner."""
    if unknown := set(changes) - set(DEFAULTS):
        raise ValueError(f"Unknown setting: {', '.join(sorted(unknown))}.")
    new = dict(changes)
    if "numbers" in new:
        found = [(n, phone10(n)) for n in new["numbers"] if n.strip()]
        if bad := [n for n, d in found if not d]:
            raise ValueError(f"Not a 10-digit US mobile number: {', '.join(bad[:3])}.")
        new["numbers"] = list(dict.fromkeys(d for _, d in found))
        if len(new["numbers"]) > MOST:
            raise ValueError(f"The list holds up to {MOST} numbers.")
    if "max_members" in new and not 1 <= new["max_members"] <= MOST:
        raise ValueError(f"The number of members must be between 1 and {MOST}.")
    if "closed_message" in new:
        new["closed_message"] = " ".join(new["closed_message"].split())[:200] or CLOSED
    if "pickup" in new:
        p = new["pickup"]
        if not p["name"].strip() or not p["address"].strip():
            raise ValueError("Enter the pickup place's name and address.")
        lng, lat = p["location"]
        if not (-115 < lng < -109 and 31 < lat < 37.1):
            raise ValueError("The pickup address isn't in Arizona. Check it.")
    return {**DEFAULTS, **kv.change(KEY, lambda was: {**(was or {}), **new})}


# ---------- joining ----------


def joined() -> int:
    return len(kv.fetch(JOINED) or [])


def join_problem(phone: str) -> str | None:
    """Why this number can't make an account, in words for them, or None."""
    s = settings()
    if s["on"] and (phone10(phone) not in s["numbers"] or joined() >= s["max_members"]):
        return s["closed_message"]
    return None


def note_joined(mid: str) -> None:
    """An account was just made. Call with kv.lock(JOINED) held since join_problem(), so two can't take the last place."""
    if settings()["on"]:
        kv.change(JOINED, lambda was: [*(was or []), mid] if mid not in (was or []) else None)


# ---------- ordering ----------


def order_problem(mid: str | None) -> str | None:
    """Why this customer can't place an order now, or None. pilot.place() asks while it holds the order lock."""
    s = settings()
    if not s["on"]:
        return None
    a = accounts.get(mid)
    if not a or phone10(a["phone"]) not in s["numbers"]:
        return s["closed_message"]
    today = dt.datetime.fromtimestamp(time.time(), PHOENIX).date()
    if s["one_order"] and any(o["status"] != "canceled" and dt.datetime.fromtimestamp(o["placed_at"], PHOENIX).date() == today for o in orders.of(a["id"])):
        return ONE_EACH
    return None


def holding() -> bool:
    """Orders wait for the team's routes: drivers aren't offered them and can't take them."""
    s = settings()
    return bool(s["on"] and s["hold"])


# ---------- what the rest of the site reads ----------


def pickup() -> dict[str, Any]:
    """Where drivers collect the bags: {"name", "address", "location": [lng, lat]}."""
    return _known()["pickup"]


def free_membership() -> bool:
    return bool(_known()["free_membership"])
