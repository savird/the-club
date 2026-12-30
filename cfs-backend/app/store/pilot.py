"""When Val takes orders: the hours and the daily order cap, set by an owner on the dashboard.

Every new order goes through place(), whether it came from the website, a text or the team. Nothing is
set to begin with, and a limit that isn't set doesn't block anything. The limits stop new orders only:
browsing, carts, chat, tracking, payment and orders already placed carry on.
"""
import datetime as dt
import re
import time
from typing import Any

from app.store import kv, orders, pilot_rules

KEY = "club:pilot"
LOCK = "club:pilot:lock"
PHOENIX = dt.timezone(dt.timedelta(hours=-7))  # Arizona has no daylight saving time
UNSET: dict[str, Any] = {"open": None, "close": None, "days": None, "daily_cap": None}
DAYS = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")  # weekday() order


class Closed(Exception):
    """A new order can't be placed now. The message is for the customer: the reason only, in full
    sentences. Checkout and Val's texts add that nothing was placed and the cart is kept."""


def settings() -> dict[str, Any]:
    return {**UNSET, **(kv.fetch(KEY) or {})}


def save(open: str | None, close: str | None, days: list[int] | None, daily_cap: int | None) -> dict[str, Any]:
    if bool(open) != bool(close):
        raise ValueError("Set both an opening and a closing time, or neither.")
    if open and close:
        if not all(re.fullmatch(r"([01]\d|2[0-3]):[0-5]\d", t) for t in (open, close)):
            raise ValueError("Times look like 09:00 or 21:30.")
        if open >= close:
            raise ValueError("Closing time must be later than opening time.")
    if days is not None and (not days or not set(days) <= set(range(7))):
        raise ValueError("Pick at least one day.")
    if daily_cap is not None and not 1 <= daily_cap <= orders.MAX:
        raise ValueError(f"The cap must be between 1 and {orders.MAX} orders a day.")
    s = {"open": open or None, "close": close or None, "days": sorted(set(days)) if days is not None else None, "daily_cap": daily_cap}
    kv.save(KEY, s)
    return s


def _clock(t: str) -> str:
    h, m = map(int, t.split(":"))
    return f"{h % 12 or 12}{f':{m:02d}' if m else ''} {'AM' if h < 12 else 'PM'}"


def orders_today(now: dt.datetime) -> int:
    """Orders placed today in Phoenix, however they came in. Canceled ones don't count."""
    return sum(1 for o in orders.all_orders() if o["status"] != "canceled"
               and dt.datetime.fromtimestamp(o["placed_at"], PHOENIX).date() == now.date())


def problem() -> str | None:
    """Why a new order can't be placed right now, in words for the customer, or None."""
    try:
        return _problem(settings())
    except Exception:
        return "Val can't take orders right now."


def _problem(s: dict[str, Any]) -> str | None:
    now = dt.datetime.fromtimestamp(time.time(), PHOENIX)
    hours = f" from {_clock(s['open'])} to {_clock(s['close'])}" if s["open"] else ""
    if s["days"] is not None and now.weekday() not in s["days"]:
        return f"Val takes orders on {', '.join(DAYS[d] for d in s['days'])}{hours}, Phoenix time."
    if s["open"] and not s["open"] <= now.strftime("%H:%M") < s["close"]:
        return f"Val takes orders{hours}, Phoenix time."
    if s["daily_cap"] is not None and orders_today(now) >= s["daily_cap"]:
        return "Val has taken all the orders it can for today."
    return None


def _not_theirs(mid: str | None) -> str | None:
    """Why the pilot's own rules (pilot_rules.py) don't let this customer order now, or None."""
    try:
        return pilot_rules.order_problem(mid)
    except Exception:
        return "Val can't take orders right now."


def place(order: dict[str, Any], key: str = "") -> dict[str, Any]:
    """Save a new order if the limits allow it, else raise Closed. One at a time, so two orders arriving
    together can't both take the last place under the cap. `key` is the checkout's own mark for this order:
    sent twice (a slow connection, a second tap), the same customer gets the order that was already placed."""
    sent = f"club:order-sent:{order.get('member')}:{key}" if key else ""
    for _ in range(100):
        if kv.claim(LOCK, 15):
            break
        time.sleep(0.1)
    else:
        raise Closed("Val is busy with other orders right now.")
    try:
        if sent and (before := orders.get(kv.fetch(sent) or "")):
            return {**before, "repeat": True}
        why = problem() or _not_theirs(order.get("member"))
        if why:
            raise Closed(why)
        o = orders.add(order)
        if sent:
            kv.save(sent, o["id"], 60 * 60 * 24)
        return o
    finally:
        kv.delete(LOCK)
