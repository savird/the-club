"""The Val team's console (the shop's /admin pages).

Every route here needs a signed-in admin whose role allows it. The shop passes the admin's session
along (x-admin-session, from cfs-frontend/src/lib/admin/session.ts); app/core/admin_auth.py checks it.
"""
import re
import time
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.agent import shop
from app.channels import onfleet, support, team
from app.core import admin_auth, geocode, passwords, trip_report
from app.store import accounts, admin_log, admin_pins, admins, call_log, cart_codes, cart_store, discounts, drivers, guests, kv, orders, pilot, pilot_rules

router = APIRouter(prefix="/admin")

@router.get("/overview")
def overview(me: dict = Depends(admin_auth.require("orders.view"))):
    """Everything the dashboard shows: each member with their live cart, the call log, the orders."""
    placed = orders.all_orders()
    people = {a["id"]: a for a in accounts.recent()}
    people |= accounts.some({o.get("member") for o in placed} - set(people))
    carts = cart_store.many(list(people))
    members = [{**{k: v for k, v in a.items() if k != "login_v"}, "cart": carts[mid]} for mid, a in people.items()]
    return {
        "at": int(time.time() * 1000),
        "me": admin_auth.profile(me),  # the dashboard shows only what this role can use
        "members": members,
        "calls": call_log.all_calls(),
        "orders": [{k: v for k, v in o.items() if k != "key"} for o in placed],
        "drivers": team.drivers(),
        "shared": kv.SHARED,  # False: carts and orders live in this process only (no database)
        "onfleet": onfleet.ENABLED,
    }


class NewClient(BaseModel):
    first: str = Field(min_length=1, max_length=40)
    last: str = Field(min_length=1, max_length=40)
    email: str = Field(max_length=120, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
    phone: str = Field(max_length=30)
    username: str = Field(max_length=60)
    password: str = Field(max_length=200)
    plan: Literal["Monthly", "Yearly"] = "Monthly"
    address: str = Field(default="", max_length=200)
    over_21: bool = False


@router.post("/clients")
def create_client(req: NewClient, me: dict = Depends(admin_auth.require("clients.create"))):
    """An owner makes a member's account for them: no ID photos and no text to Val. The driver still checks
    the ID at the door, and id_checked_at stays empty because nobody checked a photo here."""
    def no(message: str, status: int = 400) -> JSONResponse:
        return JSONResponse({"message": message}, status_code=status)

    first, last, line = (" ".join(v.split()) for v in (req.first, req.last, req.address))
    if not first or not last:
        return no("Enter their first and last name.")
    if not req.over_21:
        return no("Confirm they are 21 or older.")
    if line and len(line) < 5:
        return no("Enter the full delivery address, or leave it empty.")
    d = admins.phone10(req.phone)
    if not d:
        return no("Enter a 10-digit US mobile number.")
    try:
        name = passwords.username(req.username)
        passwords.check(req.password, name)
    except passwords.Problem as e:
        return no(e.message, e.status)
    if accounts.login(name):
        return no("That username is taken. Try another.", 409)
    if accounts.by_phone(d):
        return no("That number already has an account.", 409)
    entry = admin_log.start(me, "create client account", via="dashboard")
    with kv.lock(pilot_rules.JOINED):  # one at a time, as when they join themselves
        if pilot_rules.join_problem(d):
            admin_log.done(entry, "refused")
            return no("That number isn't on the pilot list, or the pilot is full. Change it on the Pilot page.", 403)
        a = accounts.create(d, first=first, last=last, email=req.email, plan=f"Val {req.plan}", id_checked_at=None,
                            username=name, hashed=passwords.hashed(req.password))
        if a:
            pilot_rules.note_joined(a["id"])
    if not a:
        admin_log.done(entry, "refused")
        return no("That username or number already has an account.", 409)
    if line:
        accounts.save_address(a["id"], line, line.split(",")[0][:40], geocode.find(line))
    admin_log.done(entry, "done", a["id"])
    return {"ok": True, "id": a["id"]}


class CartChange(BaseModel):
    member: str = Field(max_length=40)
    op: Literal["add", "set", "remove"]
    id: str = Field(max_length=40)
    qty: int = 1


@router.post("/cart")
def change_cart(req: CartChange, _me: dict = Depends(admin_auth.require("carts.change"))):
    """The team changes a member's cart; the member's open site shows a "From the Val team" card."""
    if not accounts.get(req.member):
        return JSONResponse({"message": "Bad request."}, status_code=400)
    if req.id not in shop.BY_ID:
        return JSONResponse({"message": "No such product."}, status_code=400)
    qty = max(0, min(50, req.qty)) or (1 if req.op == "add" else 0)
    op = "remove" if req.op == "set" and qty <= 0 else req.op
    try:
        support.change_cart(req.member, op, req.id, qty)
    except team.TeamError as e:
        return JSONResponse({"message": e.message}, status_code=e.status)
    return {"ok": True, "cart": cart_store.since(req.member, 0)}


class OrderChange(BaseModel):
    status: Literal["confirmed", "packed", "out", "delivered", "canceled"] | None = None
    driver: str | None = Field(default=None, max_length=40)  # null unassigns; leave it out to keep the driver
    notify: bool = True


@router.patch("/orders/{oid}")
async def change_order(oid: str, req: OrderChange, me: dict = Depends(admin_auth.signed_in)):
    """Move a delivery along and assign its driver (team.change_order checks the role for each)."""
    try:
        o = await team.change_order(me, oid, status=req.status, driver_id=req.driver, set_driver="driver" in req.model_fields_set, notify=req.notify)
    except team.TeamError as e:
        return JSONResponse({"message": e.message}, status_code=e.status)
    return {"ok": True, "order": o}


def _digits(s: str) -> str:
    return re.sub(r"\D", "", s or "")


SEARCHED = 5000  # accounts a name or email search looks through, newest first


def find_members(q: str) -> list[dict]:
    """Members a search names. A username, member id, email or phone matches exactly;
    otherwise a part of the username, email or name will do."""
    q = q.strip().lower().lstrip("@")
    if not q:
        return []
    if one := accounts.by_phone(q) or accounts.by_username(q) or accounts.get(q):
        return [one]
    everyone = accounts.recent(SEARCHED)
    return ([a for a in everyone if q == a["email"].lower()]
            or [a for a in everyone if q in a["id"].lower() or q in (a.get("username") or "").lower() or q in a["email"].lower() or q in accounts.name(a).lower()])


def _trip_row(o: dict) -> dict:
    """One delivery as the trip-report search lists it. A delivery still on the road has no filed
    report yet; its report page shows the record as it fills in."""
    rec = trip_report.current(o)
    report = None
    if rec:
        checks = rec.get("checks") or []
        report = {
            "number": rec.get("number"),
            "outcome": rec.get("outcome"),
            "filed_at": rec.get("filed_at"),
            "agent": (rec.get("agent") or {}).get("name"),
            "retail_value": rec.get("retail_value"),
            "charged": rec.get("charged"),
            "checks_passed": sum(1 for c in checks if c.get("status") == "pass"),
            "checks_total": sum(1 for c in checks if c.get("status") in ("pass", "fail")),  # the rest weren't recorded
            "intact": trip_report.verify(o["trip_report"]),  # False: the record changed after it was filed
        }
    return {
        "order": o["id"],
        "member": o.get("member"),
        "placed_at": o.get("placed_at"),
        "status": o.get("status"),
        "driver": (o.get("driver") or {}).get("name"),
        "address_line": o.get("address_line") or "",
        "total": o.get("total"),
        "report": report,
    }


@router.get("/trips")
def trips(username: str = Query("", max_length=80), _me: dict = Depends(admin_auth.require("trips.view"))):
    """Trip reports by member: every delivery for the member(s) the username names, newest first."""
    found = find_members(username)
    rows = [_trip_row(o) for m in found[:20] for o in orders.of(m["id"], 200)]
    rows.sort(key=lambda r: r["placed_at"] or 0, reverse=True)
    return {
        "query": username.strip(),
        "members": [{k: m.get(k) for k in ("id", "first", "last", "email", "phone")} for m in found],
        "trips": rows,
    }


@router.get("/carts/find")
def find_cart(q: str = Query("", max_length=80), me: dict = Depends(admin_auth.require("carts.view"))):
    """Find someone's cart by name, phone, email, username, order number or cart code."""
    found, by_code = find_members(q), []
    if not found and _digits(q):
        o = orders.get(f"VL-{_digits(q)}")
        found = [a for a in [accounts.get((o or {}).get("member"))] if a]
    if not found and cart_codes.looks_like(q):
        try:
            code = support.open_code(q, me)
        except team.TeamError as e:
            return JSONResponse({"message": e.message}, status_code=e.status)
        if g := guests.get(code["cart"]):
            found = [a for a in [accounts.get(g["member"])] if a]
            by_code = [] if found else [(code["code"], g, "")]
        else:
            found = [a for a in [accounts.get(code["cart"])] if a]
    return {"query": q.strip(), "carts": [
        {"kind": "member", "id": m["id"], "name": " ".join(p for p in (m.get("first"), m.get("last")) if p), "phone": m.get("phone") or "",
         "lines": cart_store.lines(m["id"])}
        for m in found
    ] + [
        {"kind": "guest", "id": code, "name": f"Guest {code}", "phone": phone, "lines": cart_store.lines(g["id"])}
        for code, g, phone in by_code or guests.find(q) if not g["member"]
    ]}


# ---------- signing in ----------


class CodeRequest(BaseModel):
    phone: str = Field(min_length=7, max_length=30)


@router.post("/auth/code")
async def auth_code(req: CodeRequest, request: Request):
    if not admins.phone10(req.phone):
        return JSONResponse({"message": "Enter a 10-digit US mobile number."}, status_code=400)
    # the same answer whether or not the number is an admin's
    return {"ok": True, "request": await admin_auth.send_code(req.phone, request.headers.get("x-club-visitor", ""))}


class CodeCheck(CodeRequest):
    request: str = Field(max_length=60)  # what /auth/code answered
    code: str = Field(min_length=1, max_length=12)


@router.post("/auth/verify")
def auth_verify(req: CodeCheck):
    done = admin_auth.sign_in(req.phone, req.request, req.code)
    if not done:
        return JSONResponse({"message": "That code didn't work. Check it, or send a new one."}, status_code=401)
    token, a = done
    return {"token": token, "me": admin_auth.profile(a)}


@router.get("/auth/me")
def auth_me(me: dict = Depends(admin_auth.signed_in)):
    return admin_auth.profile(me)


@router.post("/auth/logout")
def auth_logout(x_admin_session: str = Header(default="")):
    admin_auth.sign_out(x_admin_session)
    return {"ok": True}


# ---------- the approved admin numbers (owners only) ----------

manage = admin_auth.require("admins.manage")


def _team_list() -> dict:
    return {"admins": [{k: a.get(k) for k in ("phone", "name", "role", "fixed", "added_at", "added_by")} for a in admins.all_admins()]}


class AdminNew(BaseModel):
    phone: str = Field(max_length=30)
    name: str = Field(max_length=60)
    role: Literal["owner", "staff"]


class AdminRole(BaseModel):
    role: Literal["owner", "staff"]


def _edit(change) -> dict | JSONResponse:
    try:
        change()
    except ValueError as e:
        return JSONResponse({"message": str(e)}, status_code=400)
    except OSError:
        return JSONResponse({"message": "Couldn't save the change. The list is as it was. Try again."}, status_code=503)
    return _team_list()


@router.get("/team")
def team_list(_me: dict = Depends(manage)):
    return _team_list()


@router.post("/team")
def team_add(req: AdminNew, me: dict = Depends(manage)):
    return _edit(lambda: admins.add(req.phone, req.name, req.role, by=me["phone"]))


@router.patch("/team/{phone}")
def team_role(phone: str, req: AdminRole, _me: dict = Depends(manage)):
    return _edit(lambda: admins.set_role(phone, req.role))


@router.delete("/team/{phone}")
def team_remove(phone: str, _me: dict = Depends(manage)):
    return _edit(lambda: admins.remove(phone))


# ---------- when Val takes orders (owners only) ----------


class PilotSettings(BaseModel):
    open: str | None = Field(default=None, max_length=5)  # "09:00", Phoenix time
    close: str | None = Field(default=None, max_length=5)
    days: list[int] | None = Field(default=None, max_length=7)  # 0 is Monday; null is every day
    daily_cap: int | None = None


@router.get("/pilot")
def pilot_get(_me: dict = Depends(admin_auth.require("pilot.settings"))):
    try:
        return {"settings": pilot.settings(), "blocked": pilot.problem()}
    except OSError:
        return JSONResponse({"message": "Couldn't read the order hours. Try again."}, status_code=503)


@router.put("/pilot")
def pilot_put(req: PilotSettings, _me: dict = Depends(admin_auth.require("pilot.settings"))):
    try:
        return {"settings": pilot.save(req.open, req.close, req.days, req.daily_cap), "blocked": pilot.problem()}
    except ValueError as e:
        return JSONResponse({"message": str(e)}, status_code=400)
    except OSError:
        return JSONResponse({"message": "Couldn't save the order hours. Nothing changed. Try again."}, status_code=503)


# ---------- the pilot: who may join and order, and what drivers and reports need (owners only) ----------


class Pickup(BaseModel):
    name: str = Field(max_length=80)
    address: str = Field(max_length=160)


class License(BaseModel):
    name: str = Field(max_length=120)
    number: str = Field(max_length=60)


class PilotRules(BaseModel):
    """Only what's sent is changed."""
    on: bool | None = None
    numbers: list[Annotated[str, Field(max_length=40)]] | None = Field(default=None, max_length=2000)
    max_members: int | None = None
    one_order: bool | None = None
    hold: bool | None = None
    free_membership: bool | None = None
    closed_message: str | None = Field(default=None, max_length=400)
    pickup: Pickup | None = None
    license: License | None = None
    agents: dict[Annotated[str, Field(max_length=40)], Annotated[str, Field(max_length=60)]] | None = Field(default=None, max_length=200)  # driver id: license number


def _pilot_rules() -> dict:
    return {"settings": pilot_rules.settings(), "joined": pilot_rules.joined(),
            "drivers": [{"id": d["id"], "name": d["name"]} for d in sorted(drivers.everyone(), key=lambda d: d["name"].lower())]}


@router.get("/pilot/rules")
def pilot_rules_get(_me: dict = Depends(admin_auth.require("pilot.settings"))):
    try:
        return _pilot_rules()
    except OSError:
        return JSONResponse({"message": "Couldn't read the pilot settings. Try again."}, status_code=503)


@router.put("/pilot/rules")
def pilot_rules_put(req: PilotRules, _me: dict = Depends(admin_auth.require("pilot.settings"))):
    new = req.model_dump(exclude_none=True)
    try:
        if "license" in new:
            new["license"] = {k: v.strip() for k, v in new["license"].items()}
        if "agents" in new:
            new["agents"] = {d: n.strip() for d, n in new["agents"].items() if n.strip()}
        if "pickup" in new:
            new["pickup"] = _located(new["pickup"])
        pilot_rules.save(new)
        return _pilot_rules()
    except ValueError as e:
        return JSONResponse({"message": str(e)}, status_code=400)
    except OSError:
        return JSONResponse({"message": "Couldn't save the pilot settings. Try again."}, status_code=503)


def _located(p: dict) -> dict:
    """Where drivers go is worked out here from the address, never taken from the page."""
    p = {k: " ".join(v.split()) for k, v in p.items()}
    was = pilot_rules.settings()["pickup"]
    if not p["name"] or not p["address"]:
        raise ValueError("Enter the pickup place's name and address.")
    at = was["location"] if p["address"] == was["address"] else geocode.find(p["address"])
    if not at:
        raise ValueError("Couldn't find that pickup address. Check it, with the city and ZIP code. Nothing was saved.")
    return {**p, "location": at}


# ---------- discounts and promo codes (owners only) ----------


class PromoCode(BaseModel):
    code: str = Field(max_length=40)
    pct: int
    active: bool = True


class Discounts(BaseModel):
    member: int
    box: int
    subscribe: int
    codes: list[PromoCode] = Field(max_length=200)


def _discounts() -> dict:
    return {"discounts": discounts.current(), "box_size": shop.BOX["size"], "bank": shop.SETTINGS["payments"]["bank_connected"],
            "nobody_can_order": discounts.nobody_can_order()}


@router.get("/discounts")
def discounts_get(_me: dict = Depends(admin_auth.require("discounts.settings"))):
    try:
        discounts.refresh()
    except OSError:
        return JSONResponse({"message": "Couldn't read the discounts. Try again."}, status_code=503)
    return _discounts()


@router.put("/discounts")
def discounts_put(req: Discounts, _me: dict = Depends(admin_auth.require("discounts.settings"))):
    try:
        discounts.save(req.member, req.box, req.subscribe, [c.model_dump() for c in req.codes])
    except ValueError as e:
        return JSONResponse({"message": str(e)}, status_code=400)
    except OSError:
        return JSONResponse({"message": "Couldn't save the discounts. Nothing changed. Try again."}, status_code=503)
    return _discounts()


# ---------- your own PIN for admin by text ----------


@router.get("/pin")
def pin_get(me: dict = Depends(admin_auth.signed_in)):
    return {"set": admin_pins.is_set(me)}


class Pin(BaseModel):
    pin: str = Field(max_length=20)


@router.put("/pin")
def pin_put(req: Pin, me: dict = Depends(admin_auth.signed_in)):
    """Your own PIN only. It ends admin mode on your phone, and your phone is told, in case it wasn't you."""
    from app.channels import admin_text, support

    try:
        admin_pins.save(me, req.pin.strip())
    except ValueError as e:
        return JSONResponse({"message": str(e)}, status_code=400)
    admin_text.end(me)
    admin_log.done(admin_log.start(me, "set text PIN", via="dashboard"), "done")
    support.text(me, "Your Val text PIN was just set on the dashboard. If that wasn't you, tell an owner now.")
    return {"set": True}
