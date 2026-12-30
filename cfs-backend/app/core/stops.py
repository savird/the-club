"""The order a driver works their orders in. Our server decides it, and the driver app and Onfleet both follow it.

Earlier delivery windows come first. Within a window it's the shortest drive, starting from Val or from the
stop the driver just finished. It depends only on what has happened to the orders, never on the driver's live
position, so the next stop doesn't change while they're on their way to it.
"""
import math
import re
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from itertools import groupby
from typing import Any

from app.store import pilot_rules

VAL_AT = pilot_rules.DEFAULTS["pickup"]["location"]  # [lng, lat] of the pickup until an owner changes it (pickup_at)
AZ = timezone(timedelta(hours=-7))  # Arizona: MST all year
EXACT = 9  # up to this many stops, every order is weighed; past it, always the nearest next


def miles(a: list[float], b: list[float]) -> float:
    """Driving distance, roughly: straight line (haversine) times 1.3 for streets."""
    lng1, lat1, lng2, lat2 = map(math.radians, (*a, *b))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lng2 - lng1) / 2) ** 2
    return 2 * 3958.8 * math.asin(math.sqrt(h)) * 1.3


def pickup_at() -> list[float]:
    """Where drivers collect the bags now, as set on the dashboard."""
    return pilot_rules.pickup()["location"]


def window(o: dict[str, Any]) -> tuple[float, float] | None:
    """The delivery window ("Today", "11am - 1pm"; older orders say "Tomorrow", "11:00 AM–12:00 PM") as Unix seconds, or None."""
    m = re.fullmatch(r"(\d{1,2})(?::(\d\d))?\s*(AM|PM)?\s*[–-]\s*(\d{1,2})(?::(\d\d))?\s*(AM|PM)", (o.get("slot") or "").strip().upper())
    days = {"Today": 0, "Tomorrow": 1}.get(o.get("day") or "")
    if not m or days is None or not o.get("placed_at"):
        return None
    day = (datetime.fromtimestamp(o["placed_at"], AZ) + timedelta(days=days)).replace(hour=0, minute=0, second=0, microsecond=0)

    def at(h: str, mins: str | None, half: str) -> float:
        return (day + timedelta(hours=int(h) % 12 + (12 if half == "PM" else 0), minutes=int(mins or 0))).timestamp()

    return at(m[1], m[2], m[3] or m[6]), at(m[4], m[5], m[6])


def _shortest(found: list[dict], start: list[float]) -> list[dict]:
    at = [o["address_at"] for o in found]
    if len(found) > EXACT:
        left, here, out = list(range(len(found))), start, []
        while left:
            i = min(left, key=lambda j: miles(here, at[j]))
            left.remove(i), out.append(i)
            here = at[i]
        return [found[i] for i in out]

    @lru_cache(None)
    def best(here: int, left: frozenset) -> tuple[float, tuple]:
        if not left:
            return 0.0, ()
        options = []
        for i in sorted(left):
            rest, path = best(i, left - {i})
            options.append((miles(start if here < 0 else at[here], at[i]) + rest, (i, *path)))
        return min(options)

    return [found[i] for i in best(-1, frozenset(range(len(found))))[1]]


def _route(orders: list[dict], start: list[float]) -> list[dict]:
    """These orders by window, then by the shortest drive. An address with no known spot goes last in its window."""
    def begins(o: dict) -> float:
        return (window(o) or (math.inf,))[0]

    out: list[dict] = []
    # by when the driver got them first, so equal choices always come out the same way
    for _, group in groupby(sorted(orders, key=lambda o: (begins(o), o.get("driver_at") or 0, o["id"])), key=begins):
        group = list(group)
        found = _shortest([o for o in group if o.get("address_at")], start)
        out += found + [o for o in group if not o.get("address_at")]
        start = found[-1]["address_at"] if found else start
    return out


def _picked_up(o: dict) -> float:
    return (o.get("steps") or {}).get("picked_up") or next((h["at"] for h in reversed(o.get("history") or []) if h["status"] == "out"), 0)


def plan(mine: list[dict], loading_first: bool = True) -> list[dict]:
    """One driver's unfinished orders, next one first. `mine` is all of the driver's orders, finished too.

    The door they're standing at comes first. While they're loading at Val, the other bags for the same window
    that they already had come next, so those go out in one trip. Then the bags on the road, then later trips.
    With loading_first off, it's the order of the deliveries alone (what Onfleet lists)."""
    val = pickup_at()
    road = [o for o in mine if o["status"] == "out"]
    waiting = [o for o in mine if o["status"] in ("confirmed", "packed")]
    if not road:
        return _route(waiting, val)
    left = min(_picked_up(o) for o in road)
    last = max((o for o in mine if o["status"] in ("delivered", "canceled") and (o.get("steps") or {}).get("arrived")
                and (o.get("updated") or 0) >= left and o.get("address_at")), key=lambda o: o["updated"], default=None)
    start = last["address_at"] if last else val
    door = [o for o in road if o.get("arrived_at")]
    going = door + _route([o for o in road if not o.get("arrived_at")], start)
    windows = {window(o) for o in road} - {None}
    same = [] if door else [o for o in waiting if window(o) in windows and (o.get("driver_at") or math.inf) <= left]
    later = _route([o for o in waiting if o not in same], val)
    if loading_first:
        return _route(same, val) + going + later
    return door + _route([o for o in road + same if o not in door], start) + later
