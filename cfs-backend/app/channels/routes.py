"""Routes for a day the team plans itself: today's waiting orders split between drivers, looked over on the dashboard
(/admin/routes) and sent. Nothing changes until send().

The split gives each driver as many bags as the other (one more when it's odd) for the least driving in total. Within a
route, the order is the one the driver app works in (core/stops.py). Distances are estimates: straight line times 1.3.
"""
import asyncio
import datetime as dt
import math
import secrets
import time
from itertools import combinations
from typing import Any

from app.channels import delivery, driver_push, onfleet, sms_bridge
from app.channels.team import TeamError
from app.core import geocode, stops
from app.store import accounts, drivers, kv, orders

MIN_PER_MILE = 2.6  # as the driver app estimates it
DOOR_MIN = 5  # the ID check and handing over
UNKNOWN_MIN = 15  # a drive to an address that isn't on the map
WEIGH_ALL = 10  # up to this many orders, every even split is compared
LOCK = "club:routes:sending:lock"


def _today(o: dict) -> bool:
    day = lambda t: dt.datetime.fromtimestamp(t, stops.AZ).date()
    return day(o["placed_at"]) == day(time.time())


def waiting() -> list[dict[str, Any]]:
    """Today's orders that aren't picked up yet, sent to a driver or not, oldest first."""
    found = [o for o in orders.all_orders() if o["status"] in ("confirmed", "packed") and orders.payable(o) and _today(o)]
    return sorted(found, key=lambda o: (o["placed_at"], o["id"]))


async def _on_the_map(found: list[dict]) -> list[dict]:
    """These orders with their spots looked up and saved, for addresses that came without one."""
    async def one(o: dict) -> dict:
        if o.get("address_at") or not (at := await asyncio.to_thread(geocode.find, o.get("address_line") or "")):
            return o
        return await asyncio.to_thread(orders.set_spot, o["id"], at) or o

    return list(await asyncio.gather(*(one(o) for o in found)))


# ---------- splitting ----------


def _length(group: list[dict], start: list[float]) -> float:
    total = 0.0
    for o in stops._shortest(group, start):
        total += stops.miles(start, o["address_at"])
        start = o["address_at"]
    return total


def split(found: list[dict], start: list[float]) -> tuple[list[dict], list[dict]]:
    """Two halves for the least driving in total; when two splits tie, the one with the shorter longest route."""
    known, lost = [o for o in found if o.get("address_at")], [o for o in found if not o.get("address_at")]
    n = len(known)
    if n <= WEIGH_ALL:
        halves = [set(c) for c in combinations(range(n), n // 2)]
    else:  # neighbours by direction from the store, starting from each order in turn

        x, y = start
        around = sorted(range(n), key=lambda i: math.atan2(known[i]["address_at"][1] - y, known[i]["address_at"][0] - x))
        halves = [set((around + around)[i:i + n // 2]) for i in range(n)]

    def cost(half: set[int]) -> tuple[float, float]:
        a, b = (_length([o for i, o in enumerate(known) if (i in half) == side], start) for side in (True, False))
        return round(a + b, 3), max(a, b)

    best = min(halves, key=cost)
    a, b = [o for i, o in enumerate(known) if i in best], [o for i, o in enumerate(known) if i not in best]
    for o in lost:
        (a if len(a) < len(b) else b).append(o)
    return (b, a) if len(b) > len(a) else (a, b)


# ---------- times ----------


def _arrivals(route: list[dict], start: list[float], leave_at: float) -> dict[str, float]:
    at, out = leave_at, {}
    for o in route:
        here = o.get("address_at")
        at += 60 * (stops.miles(start, here) * MIN_PER_MILE if here else UNKNOWN_MIN)
        out[o["id"]] = at
        at += 60 * DOOR_MIN
        start = here or start
    return out


def _range(at: float, minutes: int, step: int, window: tuple[float, float] | None) -> list[int]:
    """`minutes` wide around `at`, on the clock's `step` minutes, and inside the window unless it's truly running late."""
    width, step = minutes * 60, step * 60
    lo = round((at - width / 2) / step) * step
    if window:
        if at <= window[1]:
            lo = min(lo, window[1] - width)
        lo = max(lo, window[0])
    return [int(lo), int(lo + width)]


def between(o: dict[str, Any]) -> list[int] | None:
    """When this order should arrive, for its member: an hour once its route is sent, half an hour once the driver
    has the bags, worked out again as stops are finished. None when it isn't on a route, or is at the door or over."""
    r = o.get("route")
    if not r or not o.get("driver") or o.get("arrived_at") or o["status"] not in ("confirmed", "packed", "out"):
        return None
    if o["status"] != "out":
        return r["between"]
    mine = [x for x in orders.all_orders() if (x.get("driver") or {}).get("id") == o["driver"]["id"]]
    road = [x for x in stops.plan(mine, loading_first=False) if x["status"] == "out"]
    left = min(stops._picked_up(x) for x in road) if road else time.time()
    done = [x for x in mine if x["status"] in ("delivered", "canceled") and (x.get("steps") or {}).get("arrived") and (x.get("updated") or 0) >= left]
    last = max(done, key=lambda x: x["updated"], default=None)
    start = (last or {}).get("address_at") or stops.pickup_at()
    since = last["updated"] if last else left
    if road and road[0].get("arrived_at"):  # someone else's door: they're there now
        at_door, road = road[0], road[1:]
        start, since = at_door.get("address_at") or start, at_door["arrived_at"] + DOOR_MIN * 60
    at = _arrivals(road, start, since).get(o["id"])
    if at is None:
        return r["between"]
    first = _arrivals(road, start, since)[road[0]["id"]]
    at += max(0, time.time() - first)  # running late moves every stop after it
    return _range(at, 30, 5, stops.window(o))


# ---------- planning ----------


def _name(o: dict) -> str:
    c = o.get("customer") or {}
    return " ".join(p for p in (c.get("first"), c.get("last")) if p) or "Member"


def _drivers(ids: list[str]) -> list[dict]:
    on = {d["id"]: d for d in drivers.active()}
    if not ids or len(ids) > 2 or len(set(ids)) != len(ids):
        raise TeamError(400, "Pick one or two drivers.")
    if any(i not in on for i in ids):
        raise TeamError(400, "One of those drivers can't take deliveries now.")
    return [on[i] for i in ids]


def _checked(groups: list[dict], found: list[dict]) -> list[list[dict]]:
    by_id, seen = {o["id"]: o for o in found}, set()
    out = []
    for g in groups:
        for i in g["orders"]:
            if i in seen:
                raise TeamError(400, f"Order {i} is on both routes.")
            if i not in by_id:
                raise TeamError(409, f"Order {i} was picked up, canceled or isn't from today. Make the routes again.")
            seen.add(i)
        out.append([by_id[i] for i in g["orders"]])
    return out


def _described(d: dict, group: list[dict], start: list[float], leave: float) -> dict[str, Any]:
    route = stops._route(group, start)
    at = _arrivals(route, start, leave)
    here, miles = start, 0.0
    for o in route:
        if o.get("address_at"):
            miles += stops.miles(here, o["address_at"])
            here = o["address_at"]
    return {
        "driver": {"id": d["id"], "name": d["name"]}, "miles": round(miles, 1),
        "done_at": int(at[route[-1]["id"]] + DOOR_MIN * 60) if route else None,
        "late": any(at[o["id"]] > w[1] for o in route if (w := stops.window(o))),
        "stops": [{"id": o["id"], "customer": _name(o), "address": o.get("address_line") or "", "location": o.get("address_at"),
                   "units": sum(l["qty"] for l in o.get("lines", [])), "at": int(at[o["id"]]), "between": _range(at[o["id"]], 60, 15, stops.window(o)),
                   "sent": bool(o.get("route")), "driver": (o.get("driver") or {}).get("id")} for o in route],
    }


async def plan(driver_ids: list[str], groups: list[dict] | None = None) -> dict[str, Any]:
    """The routes as they'd be sent. Without `groups` the orders are split here; with them, that split is kept."""
    who = await asyncio.to_thread(_drivers, driver_ids)
    found = await _on_the_map(await asyncio.to_thread(waiting))
    place = await asyncio.to_thread(stops.pilot_rules.pickup)
    start = place["location"]
    if groups is None:
        parts = [found] if len(who) == 1 else list(await asyncio.to_thread(split, found, start))
    else:
        if [g["driver"] for g in groups] != driver_ids:
            raise TeamError(400, "The routes don't match the drivers.")
        parts = _checked(groups, found)
    windows = [w for o in found if (w := stops.window(o))]
    leave = max(time.time(), min((w[0] for w in windows), default=0))
    return {
        "start": place, "leave_at": int(leave), "window": [int(min(w[0] for w in windows)), int(max(w[1] for w in windows))] if windows else None,
        "routes": [_described(d, part, start, leave) for d, part in zip(who, parts)],
    }


async def send(groups: list[dict], text: bool) -> dict[str, Any]:
    """Give each driver their route: assigns the orders, alerts the driver once and texts members their hour.
    Sending again moves what changed and leaves the rest."""
    groups = [g for g in groups if g["orders"]]
    if not groups:
        raise TeamError(400, "There are no orders to send.")
    if not kv.claim(LOCK, 90):
        raise TeamError(409, "Routes are being sent right now. Wait a moment.")
    try:
        p = await plan([g["driver"] for g in groups], groups)
        people = {d["id"]: d for d in drivers.active()}
        problems: list[str] = []
        told: list[tuple[dict, bool]] = []
        for r in p["routes"]:
            d, rid, changed = people[r["driver"]["id"]], secrets.token_hex(4), False
            for n, s in enumerate(r["stops"], 1):
                was = orders.get(s["id"])
                if not was or was["status"] not in ("confirmed", "packed"):
                    problems.append(f"{s['id']} was picked up or canceled just now, so it wasn't sent.")
                    continue
                before = (was.get("driver") or {}).get("id")
                place = {"id": rid, "n": n, "of": len(r["stops"]), "between": s["between"]}
                if before != d["id"]:
                    changed = True
                    if task := delivery.open_task(was):
                        try:
                            await asyncio.to_thread(onfleet.assign, task, drivers.worker(d["id"]))
                        except onfleet.OnfleetError as e:  # the driver works from Val's own page: Onfleet doesn't hold it up
                            problems.append(f"{s['id']} isn't assigned in Onfleet. {e}")
                    await delivery.move(s["id"], driver=d, set_driver=True, route=place)
                    if before:
                        await asyncio.to_thread(driver_push.gone, before, s["id"])
                o = orders.set_route(s["id"], place)
                if o:
                    told.append((o, (was.get("route") or {}).get("between") != s["between"]))
            if changed:
                await asyncio.to_thread(driver_push.route, d["id"], r["stops"][0]["id"])
            await delivery.send_order(d["id"])
        texted = 0
        if text:
            one_at = asyncio.Semaphore(4)

            async def tell(o: dict) -> bool:
                async with one_at:
                    t = await sms_bridge.notify_order(o, "route")
                sent = bool(t.get("sent"))
                orders.note_text(o["id"], {"status": "route", "sent": sent, **({"text": t.get("text")} if sent else {"reason": t.get("reason") or "Val couldn't send the text."})})
                if not sent:
                    problems.append(f"{o['id']}: the text wasn't sent. {t.get('reason') or ''}".strip())
                return sent

            texted = sum(await asyncio.gather(*(tell(o) for o, new in told if new)))
    finally:
        kv.delete(LOCK)
    return {"ok": True, "routes": p["routes"], "texted": texted, "problems": problems}
