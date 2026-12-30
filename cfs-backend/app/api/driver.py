"""The driver app (the shop's /driver pages): go online, take an order, pick it up, check ID, hand it off.

Works on the same orders as the admin's Deliveries board, so every step shows there, on the member's
tracking page and in Onfleet (assignments), and Val texts the member as the status moves.
Every call needs a driver signed in with their username and password (core/driver_auth.py), and a driver can
only read and work their own deliveries. An order nobody has yet is offered with its area, not its address.
Drivers never see a member's phone number or full surname.
"""
import asyncio
import time
from datetime import datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Depends, Header, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.agent import shop
from app.channels import delivery, driver_push, onfleet, sms_bridge
from app.core import driver_auth, passwords, stops, trip_report
from app.store import drivers, kv, messages, orders, pilot_rules

signin = APIRouter(prefix="/driver/login")
router = APIRouter(prefix="/driver")
ME = Depends(driver_auth.own)  # the signed-in driver; 403 when the path names another one


# Demo pay: guaranteed base plus distance, plus the member's whole tip.
BASE_PAY = 5.50
PER_MILE = 0.65


# ---------- signing in ----------


class Login(BaseModel):
    username: str = Field(max_length=60)
    password: str = Field(max_length=200)


@signin.post("")
def login(req: Login, request: Request):
    try:
        token = driver_auth.sign_in(req.username, req.password, request.headers.get("x-club-visitor", ""))
    except passwords.TooMany as e:
        return JSONResponse({"message": str(e)}, status_code=429, headers={"Retry-After": str(passwords.WINDOW_S)})
    if not token:
        return JSONResponse({"message": "That username and password don't match. Ask the Val team if you need a new password."}, status_code=401)
    return {"token": token}


@signin.post("/out")
def login_out(x_driver_session: str = Header(default="")):
    driver_auth.sign_out(x_driver_session)
    return {"ok": True}


# ---------- driving ----------


def _miles(a: list[float], b: list[float]) -> float:
    """Driving distance, roughly: straight line (haversine) times 1.3 for streets."""
    return round(stops.miles(a, b), 1)


def drive_minutes(o: dict) -> int | None:
    """The estimated drive from Val to this member, as the driver app counts it down. None when the address
    has no known spot, or the driver has another order on the road (the time to this one isn't known then)."""
    where = o.get("address_at")
    if not where or not orders.sole_stop(o):
        return None
    here = _here((o.get("driver") or {}).get("id"))
    out_at = next((h["at"] for h in reversed(o.get("history") or []) if h["status"] == "out"), None)
    if o["status"] == "out" and out_at and here:
        # The page counts down from when the order left, so: the time already driven plus what's left from
        # where the driver really is. The spot itself never goes to the page, only these minutes.
        return max(1, round((here["at"] - out_at) / 60 + _miles([here["lng"], here["lat"]], where) * 2.6 + 2))
    return _minutes(_miles(stops.pickup_at(), where)) - 4


# Where each online driver is: only the latest spot, forgotten when they go offline or it stops coming.
SPOT_FRESH_S = 180


def _spot_key(did: str) -> str:
    return f"club:driver-at:{did}"


def _here(did: str | None) -> dict | None:
    at = kv.get(_spot_key(did)) if did else None
    return at if at and time.time() - at["at"] < SPOT_FRESH_S else None


def _minutes(miles: float) -> int:
    return max(8, round(miles * 2.6 + 6))  # pickup plus drive


def _view(o: dict) -> dict:
    """An order as a driver sees it."""
    m = o.get("customer") or {}  # their name when they ordered
    first = m.get("first") or "Member"
    last = (m.get("last") or "").strip()
    where = o.get("address_at")
    miles = _miles(stops.pickup_at(), where) if where else 4.2
    tip = float(o.get("tip") or 0)
    distance = round(miles * PER_MILE, 2)
    items = [
        {"id": l["id"], "qty": l["qty"], "name": shop.BY_ID[l["id"]]["name"], "brand": shop.BY_ID[l["id"]].get("brand", ""),
         "category": shop.BY_ID[l["id"]].get("category", "")}
        for l in o.get("lines", []) if l["id"] in shop.BY_ID
    ]
    return {
        "id": o["id"],
        "status": o["status"],
        "steps": o.get("steps") or {},
        "driver": (o.get("driver") or {}).get("id"),
        # first name and initial, as on the bag
        "customer": f"{first} {last[:1]}.".strip() if last else first,
        "customer_full": f"{first} {last}".strip(),  # what the ID must say (shown only once accepted)
        "address_label": o.get("address_label") or "",
        "address_line": o.get("address_line") or "",
        "location": where,
        "pickup": pilot_rules.pickup(),
        "day": o.get("day") or "Today",
        "slot": o.get("slot") or "",
        "items": items,
        "units": sum(i["qty"] for i in items),
        "miles": miles,
        "minutes": _minutes(miles),
        "pay": {"base": BASE_PAY, "distance": distance, "tip": tip, "total": round(BASE_PAY + distance + tip, 2)},
        "placed_at": o.get("placed_at"),
        "history": o.get("history") or [],
        "id_check": o.get("id_check"),
        "problem": o.get("problem"),
        "trip_report": (o.get("trip_report") or {}).get("number"),
        **({"route": {k: o["route"][k] for k in ("id", "n", "of")}} if o.get("route") else {}),
    }


def _offer(o: dict) -> dict:
    """An order nobody has yet, as every online driver sees it: the pay, the bag and the area. The street,
    the exact spot and the member's surname come once it's theirs."""
    v = _view(o)
    parts = [p.strip() for p in v["address_line"].split(",") if p.strip()]
    return {**v, "customer_full": v["customer"], "address_line": ", ".join(parts[-2:]) if len(parts) > 2 else "", "location": None}


@router.get("/roster")
def roster(me: dict = Depends(driver_auth.signed_in)):
    """Who is signed in, as a list of one: the app has always read it that way."""
    return {"drivers": [me], "onfleet": onfleet.ENABLED}


PHOENIX = timezone(timedelta(hours=-7))  # Arizona keeps this all year


def _week(mine: list[dict]) -> list[dict]:
    """What this driver earned on each of the last 7 days (Phoenix days), today last."""
    today = datetime.now(PHOENIX).date()
    days = {(today - timedelta(days=n)).isoformat(): {"deliveries": 0, "total": 0.0} for n in range(6, -1, -1)}
    for o in mine:
        at = next((h["at"] for h in reversed(o.get("history") or []) if h["status"] == "delivered"), None)
        day = days.get(datetime.fromtimestamp(at, PHOENIX).date().isoformat()) if at and o["status"] == "delivered" else None
        if day:
            day["deliveries"] += 1
            day["total"] = round(day["total"] + _view(o)["pay"]["total"], 2)
    return [{"day": d, **v} for d, v in days.items()]


@router.get("/{did}/board")
def board(did: str, me: dict = ME):
    """Everything the driver app shows: open offers, this driver's active order, today's finished ones."""
    day_start = time.time() - 60 * 60 * 18
    all_o = orders.all_orders()
    offers = [] if pilot_rules.holding() else [o for o in all_o if o["status"] in ("confirmed", "packed") and not o.get("driver") and orders.payable(o)]
    mine = [o for o in all_o if (o.get("driver") or {}).get("id") == did]
    active = stops.plan(mine)  # the app works the first one
    chats = messages.waiting([o["id"] for o in active])
    done = [o for o in mine if o["status"] in ("delivered", "canceled") and (o.get("updated") or 0) > day_start]
    return {
        "at": int(time.time() * 1000),
        "driver": me,
        "offers": [_offer(o) for o in sorted(offers, key=lambda o: o.get("placed_at") or 0)],
        "active": [{**_view(o), **chats[o["id"]]} for o in active],
        "done": [{**_view(o), "finished_at": o.get("updated")} for o in sorted(done, key=lambda o: -(o.get("updated") or 0))],
        "week": _week(mine),
    }


class Message(BaseModel):
    text: str = Field(max_length=messages.LONGEST)
    key: str = Field(default="", max_length=60)  # the app's own mark for it, so a retry sends it once


def _theirs(did: str, oid: str) -> dict | None:
    o = orders.get(oid)
    return o if o and (o.get("driver") or {}).get("id") == did else None


NOT_YOURS = JSONResponse({"message": "This isn't your order any more."}, status_code=409)


@router.get("/{did}/orders/{oid}/messages")
def read_messages(did: str, oid: str, _me: dict = ME):
    """The driver has the conversation with this order's member open."""
    o = _theirs(did, oid)
    return {"messages": messages.read(oid, "driver"), "open": messages.is_open(o)} if o else NOT_YOURS


@router.post("/{did}/orders/{oid}/messages")
async def send_message(did: str, oid: str, req: Message, _me: dict = ME):
    """The driver writes to the member. It shows on their order page, and Val texts it to them if they aren't looking."""
    o = await asyncio.to_thread(_theirs, did, oid)
    if not o:
        return NOT_YOURS
    try:
        m, new = await asyncio.to_thread(messages.send, o, "driver", o["driver"]["name"].split()[0], req.text, req.key)
    except messages.Refused as e:
        return JSONResponse({"message": str(e)}, status_code=409)
    if new and not await asyncio.to_thread(messages.watching, oid, "member"):
        await sms_bridge.pass_on(o, m["name"], m["text"])
    return {"messages": await asyncio.to_thread(messages.read, oid, "driver"), "open": True}


class Spot(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)
    accuracy: float = Field(default=0, ge=0, le=100000)  # meters


@router.post("/{did}/location")
def location(did: str, req: Spot, _me: dict = ME):
    """The driver app says where the driver is, every few seconds while they're online."""
    kv.put(_spot_key(did), {**req.model_dump(), "at": time.time()}, SPOT_FRESH_S)
    return {"ok": True}


@router.post("/{did}/offline")
def offline(did: str, _me: dict = ME):
    """The driver went offline: forget where they were, and stop alerts to the web page."""
    kv.put(_spot_key(did), None, 1)
    driver_push.forget(did)
    return {"ok": True}


# ---------- alerts for the web page (driver_push.py) ----------


class Phone(BaseModel):
    address: str = Field(max_length=1000)  # where the browser's maker takes pushes for this phone


@router.get("/alerts/key")
def alerts_key(_me: dict = Depends(driver_auth.signed_in)):
    return {"key": driver_push.public_key()}


@router.post("/{did}/alerts")
def alerts_on(did: str, req: Phone, _me: dict = ME):
    """This phone wants alerts, until the driver goes offline."""
    if not driver_push.allowed(req.address):
        return JSONResponse({"message": "This browser can't get alerts."}, status_code=400)
    driver_push.add(did, req.address)
    return {"ok": True}


@router.post("/alerts")
def alerts(req: Phone, me: dict = Depends(driver_auth.signed_in)):
    """A push woke this phone: what to show, as things stand now. The words match the iOS app's (Dash.swift)."""
    return {"alerts": [a for w in driver_push.take(me["id"], req.address) if (a := _alert(w["kind"], w["order"], me["id"]))]}


def _alert(kind: str, oid: str, did: str) -> dict | None:
    o = orders.get(oid)
    if not o:
        return None
    has = (o.get("driver") or {}).get("id")
    if kind == "offer":
        if has or o["status"] not in ("confirmed", "packed") or not orders.payable(o):
            return {"id": f"offer-{oid}", "title": "That order was taken", "body": "Another one will come along."}
        v = _offer(o)
        by = v["slot"].replace("-", "–").split("–")[-1].strip() or "ASAP"
        return {"id": f"offer-{oid}", "title": f"New order · ${v['pay']['total']:.2f}", "body": f"{v['miles']:g} mi, deliver by {by}. Open Val Driver to accept."}
    if kind == "gone":
        if has == did and o["status"] != "canceled":
            return None  # they have it again
        what = "was canceled" if o["status"] == "canceled" else "was taken off you by the team"
        return {"id": f"gone-{oid}", "title": f"Order {oid} {what}", "body": "Open Val Driver for what to do next."}
    if has != did:
        return None
    v = _view(o)
    if kind == "route":
        n = (o.get("route") or {}).get("of", 1)
        return {"id": f"route-{oid}", "title": "Your route is ready", "body": f"{n} {'stop' if n == 1 else 'stops'}. Head to {v['pickup']['name']}."}
    if kind == "given":
        return {"id": f"given-{oid}", "title": "New order from the team", "body": f"{oid} for {v['customer']}. Head to Val."}
    chat = messages.waiting([oid])[oid]
    if not chat["unread"]:
        return None
    return {"id": f"chat-{oid}", "title": f"Message from {v['customer'].split()[0]}", "body": chat["last_message"] or "Open Val Driver to read it."}


class IdCheck(BaseModel):
    valid_id: bool = False  # a valid, unexpired government photo ID
    age_21: bool = False  # 21 or older by the date of birth on it
    name_match: bool = False  # the name matches the order
    dob: str = Field(default="", max_length=10)  # what the driver typed from the ID (YYYY-MM-DD), for the trip record


class Step(BaseModel):
    action: Literal["accept", "drop", "at_store", "picked_up", "arrived", "delivered", "undeliverable"]
    id_check: IdCheck | None = None
    reason: Literal["no_id", "under_21", "name_mismatch", "no_answer", "refused"] | None = None


PROBLEMS = {
    "no_id": "No valid ID at the door",
    "under_21": "Recipient under 21",
    "name_mismatch": "Name on the ID didn't match the order",
    "no_answer": "No one answered",
    "refused": "Order refused",
}


def _out_of_step(o: dict, action: str) -> str | None:
    """Why this step can't happen now, or None. The steps go in order: at the store (bag checked and sealed
    in the app), picked up, arrived, then delivered or returned. A finished order never moves again."""
    waiting, steps = o["status"] in ("confirmed", "packed"), o.get("steps") or {}
    if o["status"] in ("delivered", "canceled"):
        return "This order is already finished."
    if action in ("at_store", "picked_up") and not waiting:
        return "This order is already picked up."
    if action == "picked_up":
        if not steps.get("at_store"):
            return "Arrive at Val and check the bag first."
        if not orders.payable(o):
            return "This order's payment didn't go through. Leave the bag at Val."
    if action in ("arrived", "delivered", "undeliverable"):
        if o["status"] != "out":
            return "Pick the order up first."
        if action != "arrived" and not o.get("arrived_at"):
            return "Mark that you've arrived first."
    return None


# A step sent twice (a slow connection, a second tap) is answered with the order as it is.
_ALREADY = {
    "picked_up": lambda o: o["status"] == "out" and bool((o.get("steps") or {}).get("picked_up")),
    "arrived": lambda o: o["status"] == "out" and bool(o.get("arrived_at")),
    "delivered": lambda o: o["status"] == "delivered",
    "undeliverable": lambda o: o["status"] == "canceled" and bool(o.get("problem")),
}


def _file_trip(oid: str) -> dict | None:
    """Every step is done: file the trip report (the transportation record) on the order."""
    o = orders.get(oid)
    return orders.set_trip(oid, trip_report.build(o)) if o else None


@router.post("/{did}/orders/{oid}")
async def step(did: str, oid: str, req: Step, d: dict = ME):
    """One step of the delivery. Each moves the order the same way the admin's board would."""
    o = orders.get(oid)
    if not o:
        return JSONResponse({"message": "That order is gone."}, status_code=404)
    owner = (o.get("driver") or {}).get("id")
    task = delivery.open_task(o)

    if req.action == "accept":
        if owner and owner != did:
            return JSONResponse({"message": "Another driver took this order."}, status_code=409)
        if o["status"] not in ("confirmed", "packed"):
            return JSONResponse({"message": "This order isn't available any more."}, status_code=409)
        if not orders.payable(o):
            return JSONResponse({"message": "This order isn't paid yet."}, status_code=409)
        if not owner and pilot_rules.holding():
            return JSONResponse({"message": "The Val team is sending routes today. Yours will show up here."}, status_code=409)
        if task:
            try:
                await asyncio.to_thread(onfleet.assign, task, drivers.worker(did))
            except onfleet.OnfleetError as e:
                return JSONResponse({"message": f"Couldn't assign you in Onfleet. {e}"}, status_code=502)
        o = await delivery.move(oid, driver=d, set_driver=True)
        o = orders.mark(oid, "accepted") or o
        await delivery.send_order(did)
        return {"ok": True, "order": _view(o)}

    if owner != did:
        return JSONResponse({"message": "This isn't your order any more."}, status_code=409)

    if _ALREADY.get(req.action, lambda _: False)(o):
        return {"ok": True, "order": _view(o)}
    problem = _out_of_step(o, req.action)
    if problem and req.action != "drop":
        return JSONResponse({"message": problem}, status_code=409)

    if req.action == "drop":
        if o["status"] not in ("confirmed", "packed"):
            return JSONResponse({"message": "You've picked this order up. Deliver it or return it to Val."}, status_code=409)
        if task:
            try:
                await asyncio.to_thread(onfleet.assign, task, None)
            except onfleet.OnfleetError:
                pass
        o = await delivery.move(oid, driver=None, set_driver=True)
        if o:
            await asyncio.to_thread(driver_push.offer, o, did)
        return {"ok": True, "order": _view(o)}

    if req.action == "at_store":
        o = orders.mark(oid, "at_store")
    elif req.action == "picked_up":
        if o["status"] == "confirmed":  # the team handed it over: it was packed
            await delivery.move(oid, status="packed", notify=False)
        o = await delivery.move(oid, status="out")
        o = orders.mark(oid, "picked_up") or o
    elif req.action == "arrived":
        o = orders.mark(oid, "arrived")
    elif req.action == "delivered":
        c = req.id_check
        if not c or not (c.valid_id and c.age_21 and c.name_match):
            return JSONResponse({"message": "Check the ID first: valid, 21 or older, and the name matches."}, status_code=400)
        orders.mark(oid, "id_checked", {"id_check": {**c.model_dump(), "at": time.time(), "by": d["name"]}})
        o = await delivery.move(oid, status="delivered")
        o = _file_trip(oid) or o
        o = await delivery.close_task(oid, True, "Delivered in the Val Driver app. ID checked.") or o
    elif req.action == "undeliverable":
        if not req.reason:
            return JSONResponse({"message": "Say what went wrong."}, status_code=400)
        orders.mark(oid, "returned", {"problem": {"reason": req.reason, "text": PROBLEMS[req.reason], "at": time.time(), "by": d["name"]}})
        o = await delivery.move(oid, status="canceled")
        o = _file_trip(oid) or o
        o = await delivery.close_task(oid, False, f"Returned to Val: {PROBLEMS[req.reason]}.") or o
    return {"ok": True, "order": _view(o)} if o else JSONResponse({"message": "That order is gone."}, status_code=404)


class RoutePickup(BaseModel):
    action: Literal["at_store", "picked_up"]
    orders: list[str] = Field(min_length=1, max_length=40)


@router.post("/{did}/route")
async def route_pickup(did: str, req: RoutePickup, d: dict = ME):
    """One step for every bag of a route at once. Safe to send again: bags already picked up stay that way."""
    ids = list(dict.fromkeys(req.orders))
    if any(not _theirs(did, i) for i in ids):
        return NOT_YOURS
    done = await asyncio.gather(*(step(did, i, Step(action=req.action), d) for i in ids))
    return next((r for r in done if isinstance(r, JSONResponse)), {"ok": True})
