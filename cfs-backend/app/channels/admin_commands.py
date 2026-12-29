"""What staff can do by text, topic by topic. Calls, shifts and carts are in support_text.py.

Each command finds the records it's about (admin_find.py), asks for a YES if it cancels, deletes, turns off,
refunds, charges or contacts a customer, and then calls the function the dashboard calls.
"""
import asyncio
import datetime as dt
import re
import secrets
from typing import Any

from app import stock
from app.agent import shop
from app.channels import admin_find as find
from app.channels import delivery, ezepay, ordering, sms_bridge, support, team
from app.channels.admin_text import Ctx, Pick, command
from app.channels.team import TeamError
from app.stock import service
from app.store import accounts, admin_log, admins, cart_store, messages, orders, pilot

NUM = r"(?P<order>(?:vl-?)?\d{3,6})"
WHICH = r"(?P<order>(?:vl-?)?\d{3,6}|.+?'s?(?: order)?)"
QUIET = r"(?P<quiet>,? (?:quietly|silently|without (?:a text|texting(?: them)?)|(?:but |and )?(?:don't|do not) text(?: them)?|no text))?"
MARK = r"(?:mark |set |move )?(?:order )?"


def _overview(ctx: Ctx) -> dict[str, Any]:
    from app.api import admin  # what the dashboard itself loads

    return admin.overview(ctx.admin)


def _tried(call, *args, **kw) -> Any:
    """The dashboard's routes turn a ValueError into its message; so do texts."""
    try:
        return call(*args, **kw)
    except ValueError as e:
        raise TeamError(400, str(e)) from None


def _phoenix(at: float) -> dt.datetime:
    return dt.datetime.fromtimestamp(at, pilot.PHOENIX)


def _when(at: float) -> str:
    t = _phoenix(at)
    return f"{t:%-I:%M %p}" if t.date() == dt.datetime.now(pilot.PHOENIX).date() else f"{t:%b %-d}"


def _worth(lines: list[dict]) -> float:
    return sum(shop.unit_price(shop.BY_ID[l["id"]], l["qty"]) * l["qty"] for l in lines if l["id"] in shop.BY_ID)


def _money(n: float) -> str:
    return f"${n:,.2f}"


# ------------------------------------------------------------ dashboard

@command("numbers", action="orders.view", topic="dashboard", help="numbers: today's sales, deliveries, calls and carts",
         say=[r"(?:show |give me |what are |how are )?(?:the |today's |me )*(?:numbers|stats|dashboard|summary|overview|status|sales)(?: today| now)?", r"how(?:'s| is) (?:it going|today|business)(?: today)?"])
async def _numbers(ctx):
    """The four headline numbers and the pipeline, worked out as components/admin/Dashboard.tsx does."""
    d = _overview(ctx)
    now = dt.datetime.now(pilot.PHOENIX).date()
    today = [o for o in d["orders"] if o["status"] != "canceled" and _phoenix(o["placed_at"]).date() == now]
    n = lambda s, among: sum(1 for o in among if o["status"] == s)  # noqa: E731
    carts = [m["cart"]["lines"] for m in d["members"] if m["cart"]["lines"]]
    calls = [c for c in d["calls"] if c["status"] in support.NEEDS_US and not c["resolved"]]
    return [f"Sales today: {_money(sum(o['total'] for o in today))}, {len(today)} order{'s' if len(today) != 1 else ''}",
            f"To pack {n('confirmed', d['orders'])}, packed {n('packed', d['orders'])}, out {n('out', d['orders'])}, delivered today {n('delivered', today)}",
            f"Calls to follow up: {len(calls)}",
            f"Open carts: {len(carts)}, {_money(sum(map(_worth, carts)))} waiting to check out"]


@command("attention", action="orders.view", topic="dashboard", help="what needs attention: calls to return, orders to pack or assign",
         say=[r"(?:what(?:'s| is| )?(?: needs)?(?: my| our)? )?(?:needs )?attention", r"what needs (?:doing|to be done)", r"to ?do"])
async def _attention(ctx):
    d = _overview(ctx)
    calls = [f"Call back {support.who(c)}" for c in d["calls"] if c["status"] in support.NEEDS_US and not c["resolved"]]
    todo = [f"{'Pack' if o['status'] == 'confirmed' else 'Assign a driver to'} {o['id']}, {find.order_name(o)}, {o['day']} {o['slot']}"
            for o in d["orders"] if o["status"] == "confirmed" or (o["status"] == "packed" and not o["driver"])]
    return [*calls, *todo] or "Nothing is waiting."


@command("activity", action="orders.view", topic="dashboard", help="activity: the latest cart changes, orders and calls",
         say=[r"(?:show )?(?:the )?(?:recent |latest )?activity", r"what(?:'s| is) (?:happening|new)"])
async def _activity(ctx):
    d = _overview(ctx)
    did = {"add": "added", "remove": "removed", "set": "changed", "order": "placed order"}
    feed = [(e["at"], f"{accounts.name(m)} cart: {did[e['kind']]} {(e.get('order') or {}).get('id') or shop.BY_ID.get(e.get('id'), {}).get('name', '')}")
            for m in d["members"] for e in m["cart"]["events"] if e["kind"] in did]
    feed += [(c["at"], f"Call: {support.who(c)}, {c['status']}") for c in d["calls"]]
    return [f"{_when(at)} {what}" for at, what in sorted(feed, reverse=True)[:14]] or "Nothing yet."


@command("log", action="admins.manage", topic="team", help="log: what was done by text, and by whom", say=[r"(?:show )?(?:the )?(?:admin |text |audit )?log"])
async def _log(ctx):
    out = []
    for e in admin_log.recent(40):
        if e["id"] == ctx.entry:
            continue
        what = "; ".join(f"{c['target']}: {_short(c['before'])} to {_short(c['after'])}" for c in e["changes"])
        out.append(f"{_when(e['at'])} {e['name']}: {e['what']}, {e['outcome']}{'. ' + what if what else ''}")
    return out or "Nothing yet."


def _short(v: Any) -> str:
    if isinstance(v, dict):
        return ", ".join(f"{k} {x if x not in (None, '') else 'none'}" for k, x in v.items())[:90]
    return ("nothing" if v in (None, "") else str(v).replace("\n", ", "))[:90]


# ------------------------------------------------------------ orders and deliveries

@command("orders", action="orders.view", topic="orders", help="orders: every active order (or: orders out, orders to pack)", fields={"status": "to pack, packed, out, delivered or canceled"},
         say=[r"(?:show |list )?(?:me )?(?:the |all )?(?:active |open )?(?:orders|deliveries)(?: (?:that are )?(?P<status>to pack|confirmed|packed|out(?: for delivery)?|delivered|canceled|cancelled))?",
              r"(?:show |list )?(?:the )?(?P<status>packed|delivered|canceled|cancelled) (?:orders|deliveries)", r"what(?:'s| is) (?P<status>out)(?: for delivery)?"])
async def _orders(ctx, status=None):
    want = {"to pack": "confirmed", "out for delivery": "out", "cancelled": "canceled"}.get((status or "").lower(), (status or "").lower())
    if want and want not in orders.STATUSES:
        raise TeamError(400, "Which orders? To pack, packed, out, delivered or canceled.")
    found = [o for o in orders.all_orders() if (o["status"] == want if want else o["status"] in find.ACTIVE)]
    return [find.order_line(o) for o in found] or f"No {find.STATUS[want] if want else 'active'} orders."


def _order_state(o: dict[str, Any]) -> dict[str, Any]:
    return {"status": o["status"], "driver": (o.get("driver") or {}).get("name")}


async def _change_order(ctx: Ctx, o: dict[str, Any], **change: Any) -> dict[str, Any]:
    ctx.before(o["id"], _order_state(o))
    after = await team.change_order(ctx.admin, o["id"], **change)
    ctx.after(_order_state(after))
    return after


async def _move(ctx: Ctx, status: str, quiet: Any = None) -> str:
    before = {"packed": ("confirmed",), "out": ("confirmed", "packed"), "confirmed": ("packed", "out", "delivered", "canceled")}
    o = find.order(ctx, before.get(status, find.ACTIVE))
    if o["status"] == status:
        return f"Order {o['id']} is already {find.STATUS[status]}."
    if o["status"] in ("delivered", "canceled") and status != "confirmed":
        return f"Order {o['id']} is already {find.STATUS[o['status']]}. To put it back, text: reopen {o['id'][3:]}"
    admins.check(ctx.admin, team.STATUS_ACTION[status])
    who, driver = find.order_name(o), (o.get("driver") or {}).get("name")
    if status == "canceled":
        ctx.confirm(f"Cancel {o['id']} for {who}, {_money(o['total'])}, {find.STATUS[o['status']]} now?{'' if quiet else ' Val texts them that it was canceled.'}")
    elif status in delivery.TEXTED and not quiet:
        if status == "out" and (not driver or not orders.payable(o)):  # it would be refused: say why now, not after a YES
            raise TeamError(409, "Assign a driver first." if orders.payable(o) else "It's waiting for its payment, so it can't go out yet.")
        ctx.confirm(f"Mark {o['id']} {find.STATUS[status]}{f' with {driver}' if driver else ''} and text {who} about it?")
    o = await _change_order(ctx, o, status=status, notify=not quiet)
    t = (o.get("texts") or [{}])[-1]
    told = "" if status not in delivery.TEXTED else " They were texted." if t.get("status") == status and t.get("sent") and not quiet else " They were not texted."
    return f"Order {o['id']} is {find.STATUS[status]}.{told}"


_ORDER = {"order": "the order's number, or whose it is"}
_QUIET = {"quiet": "yes, only if they asked not to text the customer"}


@command("packed", action="orders.pack", topic="orders", help="packed 20612: mark it packed", fields=_ORDER,
         say=[rf"{MARK}(?:pack|packed) (?:order )?{WHICH}", rf"{MARK}{WHICH}(?: is| as| to)* packed"])
async def _packed(ctx, order=None):
    return await _move(ctx, "packed")


@command("out", action="orders.send_out", topic="orders", help="out 20612: send it out, and text the customer", fields=_ORDER | _QUIET,
         say=[rf"(?:mark )?out (?:order )?{NUM}{QUIET}", rf"{MARK}{WHICH}(?: is| as| to)* out(?: for delivery)?{QUIET}", rf"send (?:out )?(?:order )?{NUM}(?: out)?{QUIET}"])
async def _out(ctx, order=None, quiet=None):
    return await _move(ctx, "out", quiet)


@command("delivered", action="orders.deliver", topic="orders", help="delivered 20612: mark it delivered", fields=_ORDER | _QUIET,
         say=[rf"(?:mark )?delivered (?:order )?{NUM}{QUIET}", rf"{MARK}{WHICH}(?: is| was| as| to)* delivered{QUIET}"])
async def _delivered(ctx, order=None, quiet=None):
    return await _move(ctx, "delivered", quiet)


@command("cancel", action="orders.cancel", topic="orders", help="cancel 20612: cancel it", fields=_ORDER | _QUIET, say=[rf"cancel (?:order )?{WHICH}{QUIET}"])
async def _cancel(ctx, order=None, quiet=None):
    return await _move(ctx, "canceled", quiet)


@command("reopen", action="orders.reopen", topic="orders", help="reopen 20612: back to being packed", fields=_ORDER,
         say=[rf"(?:reopen|un-?cancel|unpack) (?:order )?{WHICH}", rf"{MARK}{NUM}(?: is| as| to| back to)* (?:confirmed|to pack)"])
async def _reopen(ctx, order=None):
    return await _move(ctx, "confirmed")


NOBODY = ("none", "nobody", "no one", "no driver", "unassigned")


@command("assign", action="orders.assign_driver", topic="orders", help="assign Marcus to 20612 (or: unassign 20612)", fields=_ORDER | {"driver": "the driver's name, or none"},
         say=[rf"assign (?:order )?{NUM} (?:to )?(?P<driver>.+)", rf"(?:assign|give|put) (?P<driver>.+?) (?:to|on) (?:order )?{WHICH}", rf"give (?:order )?{WHICH} to (?P<driver>.+)",
              rf"assign (?:a driver to )?(?:order )?{NUM}", rf"assign order {WHICH} to (?P<driver>.+)"])
async def _assign(ctx, order=None, driver=None):
    o = find.order(ctx)
    if o["status"] in ("delivered", "canceled"):
        return f"Order {o['id']} is already {find.STATUS[o['status']]}."
    if isinstance(driver, str) and driver.lower() in NOBODY:
        return await _take_off(ctx, o)
    if not driver:
        if not (free := team.drivers()):
            raise TeamError(404, "There are no drivers to assign. Add one first.")
        raise Pick("driver", f"Who takes {o['id']}?", [(d["id"], d["name"]) for d in free])  # asked even when there's only one
    d = find.driver(ctx)
    if (o.get("driver") or {}).get("id") == d["id"]:
        return f"{d['name']} already has {o['id']}."
    await _change_order(ctx, o, driver_id=d["id"], set_driver=True)
    return f"{d['name']} has order {o['id']} for {find.order_name(o)}."


async def _take_off(ctx: Ctx, o: dict[str, Any]) -> str:
    if not o.get("driver"):
        return f"Order {o['id']} has no driver."
    await _change_order(ctx, o, set_driver=True)
    return f"Order {o['id']} has no driver now."


@command("unassign", action="orders.assign_driver", topic="orders", fields=_ORDER,
         say=[rf"unassign (?:order )?{WHICH}", rf"(?:take|remove) (?:the driver|\w+(?: \w+)?) (?:off|from) order {NUM}", rf"(?:take|remove) the driver (?:off|from) {NUM}", rf"take \w+(?: \w+)? off {NUM}"])
async def _unassign(ctx, order=None):
    return await _take_off(ctx, find.order(ctx))


@command("text customer", action="orders.text_member", topic="orders", help="text customer about 20612: send its delivery text again", fields=_ORDER,
         say=[rf"text (?:the )?(?:customer|member|client) (?:about |for )?(?:order )?{NUM}", rf"(?:re-?)?send (?:the )?(?:delivery )?text (?:again )?(?:for|about) (?:order )?{NUM}"])
async def _text_customer(ctx, order=None):
    o = find.order(ctx, delivery.TEXTED)
    if o["status"] not in delivery.TEXTED:
        raise TeamError(409, f"There's no text for an order that's {find.STATUS[o['status']]}. Val texts when it's out, delivered or canceled.")
    ctx.confirm(f"Text {find.order_name(o)} that {o['id']} is {find.STATUS[o['status']]}?")
    ctx.before(o["id"], "not sent again")
    t = await sms_bridge.notify_order(o, o["status"])
    ctx.after("texted" if t.get("sent") else f"not sent: {t.get('reason')}")
    return f"Sent to {t['to']}." if t.get("sent") else f"Not sent. {t.get('reason')}"


@command("messages", action="trips.view", topic="orders", help="messages 20612: what the driver and customer wrote", fields=_ORDER,
         say=[rf"(?:show |read )?(?:the )?messages (?:on |for |about )?(?:order )?{WHICH}", rf"{NUM} messages"])
async def _messages(ctx, order=None):
    o = find.order(ctx, orders.STATUSES)
    return [f"{_when(m['at'])} {m['name']}: {m['text']}" for m in messages.read(o["id"], None)] or f"No messages on {o['id']}."


@command("trips", action="trips.view", topic="orders", help="trips Idris: a client's trip reports", fields={"member": "the client"},
         say=[r"(?:show |find )?(?:the )?trips?(?: reports?)? (?:for |of )?(?P<member>.+)", r"(?P<member>.+?)(?:'s?)? trip(?:s| reports?)"])
async def _trips(ctx, member=None):
    from app.api import admin

    m = find.member(ctx)
    rows = admin.trips(m["id"], ctx.admin)["trips"]
    return [f"{t['order']}, {_when(t['placed_at'])}, {find.STATUS[t['status']]}: "
            + (f"report {t['report']['number']}, {t['report']['checks_passed']} of {t['report']['checks_total']} checks passed{'' if t['report']['intact'] else ', CHANGED SINCE FILING'}" if t["report"] else "no report filed")
            for t in rows] or f"{accounts.name(m)} has no deliveries."


@command("order", action="orders.view", topic="orders", help="order 20612: one order's details", fields=_ORDER,
         say=[rf"(?:show |find |what(?:'s| is) (?:in )?|where(?:'s| is) )?(?:me )?(?:order )?{NUM}", rf"(?:show |find |where(?:'s| is) )(?:me )?{WHICH} order", r"order (?P<order>(?!.*\b(?:is|has|was|needs?|just|got|and)\b).+)"])
async def _order(ctx, order=None):
    o = find.order(ctx, orders.STATUSES)
    items = [f"{l['qty']} x {shop.BY_ID[l['id']]['name']}" for l in o["lines"] if l["id"] in shop.BY_ID]
    trouble = (o.get("onfleet") or {}).get("error")
    return [find.order_line(o), *items, f"Total {_money(o['total'])}", o.get("address_line") or "",
            f"Rated {o['rating']['stars']} of 5. {o['rating'].get('comment') or ''}".strip() if o.get("rating") else "", trouble or ""]


# ------------------------------------------------------------ clients, and checking out for them

@command("clients", action="carts.view", topic="clients", help="clients: everyone with an account", say=[r"(?:show |list )?(?:me )?(?:the |all )?(?:clients|members|customers)"])
async def _clients(ctx):
    return [f"{find.member_label(m)}{', cart has ' + str(sum(l['qty'] for l in m['cart']['lines'])) if m['cart']['lines'] else ''}" for m in _overview(ctx)["members"]] or "No clients yet."


@command("client", action="carts.view", topic="clients", help="client Idris: contact details, cart and orders", fields={"member": "a name, phone, email or username"},
         say=[r"(?:show |find |look up |who(?:'s| is) )?(?:me )?(?:the )?(?:client|member|customer) (?P<member>(?!(?:has|is|was|wants?|needs?|says?|just|got)\b).+)", r"(?:look up|who(?:'s| is)) (?P<member>(?!(?:on|working|waiting|driving|delivering)\b|\w+ing \w).+)"])
async def _client(ctx, member=None):
    m = find.member(ctx)
    lines = cart_store.lines(m["id"])
    past = orders.of(m["id"], 5)
    return [f"{accounts.name(m)}, {m['phone']}, {m['email']}", f"{m['plan']} since {m['since']}", *(f"{x['label']}: {x['line']}" for x in m["addresses"]),
            f"Cart: {support.cart_text(m['id'])}" if lines else "Cart: empty", *(find.order_line(o) for o in past)]


def _slot(ctx: Ctx, day: str, ref: str | None) -> str:
    slots = ordering.SLOTS[day]
    if (picked := ctx.chosen("slot")) in slots:
        return picked
    hours = re.findall(r"\d{1,2}", re.sub(r":\d\d", "", ref or "")) if isinstance(ref, str) else []
    fit = [s for s in slots if hours and re.findall(r"\d{1,2}", re.sub(r":\d\d", "", s))[: len(hours)] == [str(int(h)) for h in hours]]
    return fit[0] if len(fit) == 1 else ctx.pick("slot", f"Which window {day.lower()}?", [(s, s) for s in slots])


@command("checkout", action="orders.checkout", topic="carts", help="check out Idris with code PILOT: place the order in their cart",
         fields={"member": "the client", "day": " or ".join(ordering.SLOTS), "slot": "the delivery window", "address": "a saved address's label, or a full street address", "promo": "a promo code"} | _QUIET,
         say=[r"(?:check ?out|place (?:an |the )?order for) (?P<member>.+?)(?:'s?)?(?: cart)?(?:,? (?P<day>today|tomorrow))?(?:,? (?:at |from |between )?(?P<slot>\d{1,2}(?::\d\d)?(?: ?[ap]m)?(?: ?(?:-|–|to|and) ?\d{1,2}(?::\d\d)?)?(?: ?[ap]m)?))?"
              r"(?:,? to (?P<address>.+?))?(?:,? (?:with|using) (?:(?:the )?(?:promo )?code )?(?P<promo>\w+)(?: code)?)?" + QUIET])
async def _checkout(ctx, member=None, day=None, slot=None, address=None, promo=None, quiet=None):
    m = find.member(ctx)
    cart = cart_store.lines(m["id"])
    promo = (promo or "").upper()
    if why := ordering.refusal(cart, promo):
        raise TeamError(409, why)
    day = (day or "Today").title()
    if day not in ordering.SLOTS:
        raise TeamError(400, f"Val only delivers {' or '.join(ordering.SLOTS).lower()}. Nothing was placed.")
    slot = _slot(ctx, day, slot)
    saved = accounts.address(m, address)
    typed = "" if saved else (address or "")
    if not saved and not (len(typed) >= 10 and re.match(r"\d", typed)):
        raise TeamError(400, f"{'That is not one of their saved addresses' if typed else 'There is no address on their account'}. Add a full street address: check out, their name, to, then the address.")
    where = saved["line"] if saved else typed
    amounts = shop.order_totals(cart, code=promo)
    items = ", ".join(f"{l['qty']} x {shop.BY_ID[l['id']]['name']}" for l in cart if l["id"] in shop.BY_ID)
    ctx.confirm(f"Place this order for {accounts.name(m)}? {items}. {_money(amounts['total'])}{f' with code {promo}' if promo else ''}. {day} {slot} to {where}.{'' if quiet else ' Val texts them.'}")
    ctx.before(f"{accounts.name(m)}'s cart", support.cart_text(m["id"]))
    try:
        r = await sms_bridge.admin_checkout(m["id"], day, slot, saved["id"] if saved else "", typed, promo, not quiet)
    except ValueError as e:
        raise TeamError(400, str(e)) from None
    ctx.after(f"order {r['order']['id']}, {_money(r['order']['total'])}")
    return f"Order {r['order']['id']} is placed for {accounts.name(m)}. {'They were texted.' if r['texted']['sent'] else 'They were not texted.'}"


# ------------------------------------------------------------ driver accounts

DRIVER = {"driver": "the driver's name or username"}


def _driver_state(d: dict[str, Any]) -> dict[str, Any]:
    return {k: d.get(k) for k in ("name", "username", "phone", "vehicle", "plate", "active")}


def _driver_now(ctx: Ctx, did: str) -> dict[str, Any] | None:
    return next((_driver_state(d) for d in team.list_drivers(ctx.admin) if d["id"] == did), None)


@command("drivers", action="drivers.view", topic="drivers", help="drivers: who can deliver", say=[r"(?:show |list )?(?:me )?(?:the |all )?drivers", r"who(?:'s| is| can) (?:driving|deliver(?:ing)?)"])
async def _drivers(ctx):
    return [", ".join(x for x in (d["name"], d.get("username"), d.get("vehicle"), "" if d.get("active", True) else "TURNED OFF") if x) for d in team.list_drivers(ctx.admin)] or "No drivers yet."


def _password_link(ctx: Ctx, d: dict[str, Any]) -> str:
    from app.core import driver_reset

    return f"{driver_reset.link(ctx.admin, d)}\nIt works once, for {driver_reset.TTL_S // 60} minutes."


@command("reset driver password", action="drivers.manage", topic="drivers", help="reset password for Marcus: you get a one-time link to set it", fields=DRIVER,
         say=[r"(?:reset|change|set|new)(?: a| the)?(?: new)?(?: driver)? password (?:for|of) (?P<driver>[^:=\d]+)", r"(?:reset|change|set) (?P<driver>.+?)(?:'s?)? password",
              r"(?P<driver>[^:=\d]+?) (?:has )?(?:forgot(?:ten)?|lost) (?:his|her|their|the) password"])
async def _reset_password(ctx, driver=None):
    d = find.driver(ctx, everyone=True)
    ctx.before(f"driver {d['name']}", "password as it was")
    link = _password_link(ctx, d)
    ctx.after("one-time link sent; the password changes when it's used")
    return f"Set {d['name']}'s password here: {link}"


@command("add driver", action="drivers.manage", topic="drivers", help="add driver Marcus Lee, 602 555 0160, vehicle white Kia Soul, plate ABC123",
         fields={"name": "full name", "username": "sign-in name", "phone": "mobile number", "vehicle": "color, make and model", "plate": "license plate"},
         say=[r"(?:add|create)(?: a)?(?: new)? driver(?: account)?(?: for| named| called)?(?: (?P<name>[^,\d]+?)(?:,? username (?P<username>[\w.\-]+))?(?:,? (?:phone )?(?P<phone>\+?[\d(][\d() .\-]{8,}\d))?(?:,? (?:vehicle|drives|car) (?P<vehicle>[^,]+?))?(?:,? plate (?P<plate>[\w \-]+))?)?"])
async def _add_driver(ctx, name=None, username=None, phone=None, vehicle=None, plate=None):
    name = find.need(ctx, "name", "What's the driver's full name?").title()
    username = (username or re.sub(r"[^a-z]+", ".", name.lower()).strip(".")).lower()
    ctx.before(f"driver {name}", None)
    # a password nobody has seen, until the link sets a real one
    d = await team.create_driver(ctx.admin, name=name, username=username, password="x1" + secrets.token_urlsafe(24), phone=phone or "", vehicle=vehicle or "", plate=plate or "")
    ctx.after(_driver_state(d))
    return f"{d['name']} is added, username {d['username']}. Set their password here: {_password_link(ctx, d)}"


@command("edit driver", action="drivers.manage", topic="drivers", help="change Marcus's phone to 602 555 0161 (or vehicle, plate, name, username)",
         fields=DRIVER | {"what": "phone, vehicle, plate, name or username", "value": "the new value"},
         say=[r"(?:change|set|update) (?:driver )?(?P<driver>.+?)(?:'s?)? (?P<what>phone|vehicle|car|plate|name|username)(?: number)? to (?P<value>.+)"])
async def _edit_driver(ctx, driver=None, what=None, value=None):
    d = find.driver(ctx, everyone=True)
    what = {"car": "vehicle"}.get((what or "").lower(), (what or "").lower())
    if what not in ("phone", "vehicle", "plate", "name", "username"):
        raise TeamError(400, "You can change a driver's phone, vehicle, plate, name or username.")
    value = find.need(ctx, "value", f"What's the new {what}?")
    ctx.before(f"driver {d['name']}", _driver_state(d))
    await team.update_driver(ctx.admin, d["id"], **{what: value})
    now = _driver_now(ctx, d["id"]) or {}
    ctx.after(now)
    return f"{now.get('name', d['name'])}'s {what} is {now.get(what)}."


@command("turn off driver", action="drivers.manage", topic="drivers", help="disable driver Marcus (or: enable driver Marcus)", fields=DRIVER,
         say=[r"(?:disable|deactivate|turn off|suspend) (?:driver )?(?P<driver>.+)"])
async def _driver_off(ctx, driver=None):
    d = find.driver(ctx, everyone=True)
    if not d["active"]:
        return f"{d['name']} is already turned off."
    has = [o["id"] for o in orders.all_orders() if (o.get("driver") or {}).get("id") == d["id"] and o["status"] in find.ACTIVE]
    ctx.confirm(f"Turn off {d['name']}? They're signed out and can't take deliveries.{' They have ' + ', '.join(has) + '.' if has else ''}")
    ctx.before(f"driver {d['name']}", _driver_state(d))
    r = await team.set_driver_active(ctx.admin, d["id"], False) or {}
    ctx.after({**(_driver_now(ctx, d["id"]) or {}), "released": r.get("released") or []})
    return " ".join([f"{d['name']} is turned off.", f"Needs a new driver: {', '.join(r['released'])}." if r.get("released") else "", f"Still out with them: {', '.join(r['still_out'])}." if r.get("still_out") else ""]).strip()


@command("turn on driver", action="drivers.manage", topic="drivers", fields=DRIVER, say=[r"(?:enable|activate|reactivate|turn on) (?:driver )?(?P<driver>.+)"])
async def _driver_on(ctx, driver=None):
    d = find.driver(ctx, everyone=True)
    if d["active"]:
        return f"{d['name']} is already on."
    ctx.before(f"driver {d['name']}", _driver_state(d))
    await team.set_driver_active(ctx.admin, d["id"], True)
    ctx.after(_driver_now(ctx, d["id"]))
    return f"{d['name']} can sign in and take deliveries again."


@command("delete driver", action="drivers.manage", topic="drivers", help="delete driver Marcus", fields=DRIVER, say=[r"(?:delete|remove) (?:the )?driver (?P<driver>.+)"])
async def _delete_driver(ctx, driver=None):
    d = find.driver(ctx, everyone=True)
    ctx.confirm(f"Delete the driver account of {d['name']} ({d.get('username')})? This can't be undone.")
    ctx.before(f"driver {d['name']}", _driver_state(d))
    await team.delete_driver(ctx.admin, d["id"])
    ctx.after("deleted")
    return f"{d['name']}'s driver account is deleted."


# ------------------------------------------------------------ payments

@command("payments", action="payments.view", topic="payments", help="payments: today's totals and the latest payments", say=[r"(?:show )?(?:the )?(?:latest |recent )?payments"])
async def _payments(ctx):
    v = ezepay.admin_view()
    t = v["totals"]
    return [f"Collected today {_money(t['collected_today'])}, pending {_money(t['pending'])}, settled {_money(t['settled'])}, returned {_money(t['returned'])}",
            f"{len(v['awaiting'])} orders waiting for payment" if v["awaiting"] else "No orders waiting for payment",
            *(f"{p['order']} {_money(p['amount'])} {p['status']}, {_when(p['created_at'])}" for p in v["payments"][:20])]


@command("unpaid", action="payments.view", topic="payments", help="unpaid: orders waiting for payment", say=[r"(?:show )?(?:the )?(?:unpaid|awaiting payment)(?: orders)?", r"orders (?:waiting for|awaiting) payment"])
async def _unpaid(ctx):
    return [f"{a['order']} {a['member_name']}, {_money(a['total'])}{'' if a['enrolled'] else ', no bank account on file'}" for a in ezepay.admin_view()["awaiting"]] or "No orders are waiting for payment."


@command("take payment", action="payments.take", topic="payments", help="take payment for 20612: charge the bank account they enrolled", fields=_ORDER,
         say=[rf"(?:take|collect)(?: a| the)? payment (?:for|on) (?:order )?{WHICH}", rf"charge (?:order )?{NUM}"])
async def _take(ctx, order=None):
    o = find.order(ctx)
    pay = lambda x: (x.get("payment") or {}).get("status")  # noqa: E731
    if pay(o) in ezepay.PAID:
        return f"Order {o['id']} is already paid."
    if not ezepay.connected():
        raise TeamError(409, "No bank is connected, so a payment can't be taken.")
    ctx.confirm(f"Charge {find.order_name(o)}'s enrolled bank account {_money(o['total'])} for {o['id']}?")
    ctx.before(f"{o['id']} payment", pay(o))
    p = _tried(ezepay.pay_with_enrolled, o["id"], "phone")
    ctx.after(p["status"])
    return f"{_money(p['amount'])} is charged for {o['id']}. It's {p['status']}."


def _payment(ctx: Ctx, statuses: tuple[str, ...]) -> dict[str, Any]:
    pid = ctx.chosen("payment")
    if not pid:
        ref = find.need(ctx, "payment", "Which payment? Send its order number.")
        ref = re.sub(r"^(?:the )?(?:payment )?(?:for |on )?(?:order )?", "", ref, flags=re.I)
        d = re.sub(r"\D", "", ref)
        theirs = [p for p in ezepay.all_payments() if p["id"].lower() == ref.lower() or (d and p["order"] == f"VL-{d}")]
        found = [p for p in theirs if p["status"] in statuses]
        if not found:
            raise TeamError(404, f"The payment for {theirs[0]['order']} is already {theirs[0]['status']}." if theirs else f"There's no payment for “{ref}”.")
        pid = ctx.pick("payment", "Which payment?", [(p["id"], f"{p['order']} {_money(p['amount'])} {p['status']}, {_when(p['created_at'])}") for p in found])
    return ezepay.get_payment(pid) or {}


PAYMENT = {"payment": "the order number, or the payment's id"}


@command("settle", action="payments.update", topic="payments", help="settle 20612: mark its payment settled", fields=PAYMENT,
         say=[r"(?:mark )?settled? (?P<payment>.+)", r"mark (?P<payment>.+?)(?: as)? settled"])
async def _settle(ctx, payment=None):
    p = _payment(ctx, ("pending",))
    ctx.before(f"{p['order']} payment", p["status"])
    p = ezepay.settle(p["id"])
    ctx.after(p["status"])
    return f"The {_money(p['amount'])} payment for {p['order']} is {p['status']}."


@command("return payment", action="payments.update", topic="payments", help="refund 20612: return its payment", fields=PAYMENT | {"code": "a bank return code like R01"},
         say=[r"(?:refund|return|reverse) (?P<payment>.+?)(?: (?:with |code )*(?P<code>R\d\d))?"])
async def _return(ctx, payment=None, code=None):
    p = _payment(ctx, ("pending", "settled"))
    code = (code or "R01").upper()
    if code not in ezepay.RETURN_CODES:
        raise TeamError(400, f"I don't know the code {code}. Use one of {', '.join(ezepay.RETURN_CODES)}.")
    ctx.confirm(f"Return the {_money(p['amount'])} payment for {p['order']}? It's recorded as {code}, {ezepay.RETURN_CODES[code]}, and the order shows as unpaid.")
    ctx.before(f"{p['order']} payment", p["status"])
    p = ezepay.return_payment(p["id"], code)
    ctx.after(f"{p['status']} {code}")
    return f"The {_money(p['amount'])} payment for {p['order']} is returned."


@command("reconciliation", action="payments.view", topic="payments", help="reconciliation (or a date, 2026-12-28): the day's totals. The file is on the dashboard", fields={"date": "YYYY-MM-DD"},
         say=[r"(?:show )?(?:the )?reconciliation(?: (?:for |on )?(?P<date>\d{4}-\d\d-\d\d))?"])
async def _reconciliation(ctx, date=None):
    if date and not re.fullmatch(r"\d{4}-\d\d-\d\d", date):
        raise TeamError(400, "Send the date like 2026-12-28.")
    body, name = ezepay.reconciliation_csv(date or "")
    rows = body.strip().split("\n")
    return [f"{name[-14:-4]}: {rows[-1].split(',')[6]} dollars collected, {rows[-1].split(',')[7]}", "The full file is on the dashboard, under Payments."]


# ------------------------------------------------------------ products

STOCK = {"in_stock": "in stock", "out_of_stock": "OUT OF STOCK", "unknown": "not confirmed, so it can't be ordered"}
STOCK_SET = {"in_stock": "in stock", "out_of_stock": "out of stock", None: "automatic"}
PRODUCT = {"product": "a product, brand or category"}


@command("stock", action="carts.view", topic="products", help="stock gummies: is it in stock, and the price", fields=PRODUCT,
         say=[r"(?:check |show )?(?:the )?stock (?:of |for |on )?(?P<product>(?!now$).+)", r"(?:is|are) (?:the |any )?(?P<product>.+?) in stock", r"do we have (?:any )?(?P<product>.+?)(?: in stock)?", r"(?:price|how much) (?:of |for |is |are )?(?:the )?(?P<product>.+)"])
async def _stock(ctx, product=None):
    ref = re.sub(r"^(?:the|any) ", "", find.need(ctx, "product", "Which product?"), flags=re.I)
    return [f"{p['name']} ({p['brand']}, {p['format']}): {STOCK[stock.get(p['id'])['status']]}, {_money(p['member_price'])}" for p in support.products(ref)] or f"No product matches “{ref}”."


@command("out of stock", action="carts.view", topic="products", help="out of stock: what can't be ordered now", say=[r"(?:what(?:'s| is) |show )?(?:out of stock|sold out)(?: products| items)?", r"stock"])
async def _gone(ctx):
    t = stock.table()
    n = lambda s: [r for r in t["rows"] if r["stock"]["status"] == s]  # noqa: E731
    head = f"{len(n('in_stock'))} in stock, {len(n('out_of_stock'))} out, {len(n('unknown'))} not confirmed. Last checked: {t['checkedAt'] or 'never'}."
    trouble = [f"Checks have a problem: {t['state']['error']}"] if t["state"].get("error") else []
    return [head, *trouble, *(f"Out: {r['name']} ({r['brand']}, {r['format']}){', set by hand' if r['manual'] else ''}" for r in n("out_of_stock"))]


def _wanted(said: str | None) -> str | None:
    """in stock, out of stock or automatic, as the stock functions take it."""
    said = (said or "").lower()
    if said in ("out of stock", "sold out", "out"):
        return "out_of_stock"
    if said == "in stock":
        return "in_stock"
    if said.startswith("auto"):
        return None
    raise TeamError(400, "In stock, out of stock, or automatic?")


LASTS = {"in_stock": " For a day, then the live check decides.", "out_of_stock": " Until you set it to automatic.", None: " The live check decides now."}


@command("set stock for many", action="carts.change", topic="products", help="mark all Baked Bros in stock: several at once (or mark everything in stock)",
         fields={"products": "a brand, kind or name that covers them all, or everything", "status": "in stock, out of stock, or automatic"},
         say=[r"(?:mark|set) (?:all (?:of )?(?:the )?|every )(?P<products>.+?)(?: as| to)? (?P<status>out of stock|sold out|in stock|automatic|auto)", r"(?:mark|set) (?P<products>everything)(?: as| to)? (?P<status>out of stock|sold out|in stock|automatic|auto)"])
async def _set_stock_many(ctx, products=None, status=None):
    to = _wanted(status)
    ref = find.need(ctx, "products", "Which products?")
    names = {r["id"]: r["name"] for r in stock.table()["rows"]}  # what the Stock page lists
    ids = list(names) if re.fullmatch(r"everything|(?:the )?products?|items?|stock", ref, re.I) else [p["id"] for p in support.products(ref) if p["id"] in names]
    if not ids:
        raise TeamError(404, f"No product matches “{ref}”.")
    some = ", ".join(names[i] for i in ids[:4]) + (f" and {len(ids) - 4} more" if len(ids) > 4 else "")
    ctx.confirm(f"Mark {len(ids)} product{'' if len(ids) == 1 else 's'} {STOCK_SET[to]}? {some}.")
    ctx.before(f"stock of {len(ids)} products matching {ref}", {i: s["status"] for i, s in stock.get_many(ids).items()})
    service.set_many(ids, to, ctx.admin["name"])
    ctx.after(f"{to or 'automatic'}, set for all {len(ids)}")
    return f"{len(ids)} product{' is' if len(ids) == 1 else 's are'} {STOCK_SET[to]}.{LASTS[to]}"


@command("set stock", action="carts.change", topic="products", help="mark LA Baker out of stock (or in stock, or automatic)", fields=PRODUCT | {"status": "in stock, out of stock, or automatic"},
         say=[r"(?:mark|set) (?P<product>(?!(?:all|every|everything)\b).+?)(?: as| to)? (?P<status>out of stock|sold out|in stock|automatic|auto)", r"(?:we(?:'re| are) )?(?P<status>out) of (?P<product>(?!stock).+)"])
async def _set_stock(ctx, product=None, status=None):
    to = _wanted(status)
    p = find.product(ctx)
    ctx.before(f"stock of {p['name']}", stock.get(p["id"])["status"])
    stock.set_manual(p["id"], to, ctx.admin["name"])
    now = stock.get(p["id"])["status"]
    ctx.after(f"{now}, {'set by hand' if to else 'automatic'}")
    return f"{p['name']} is {STOCK[now]}.{LASTS[to]}"


@command("check stock", action="carts.change", topic="products", help="check stock now: ask the store's menu again", say=[r"(?:check|refresh|update) (?:the )?stock(?: now)?"])
async def _check_stock(ctx):
    r = await asyncio.to_thread(stock.refresh)
    return f"Checked. {r['items']} items on the store's menu." if r.get("ok") else f"Not checked. {r.get('note') or r.get('error')}"


@command("resume stock checks", action="admins.manage", topic="products", help="resume stock checks: after the store refused them", say=[r"(?:resume|allow|restart) (?:the )?(?:stock )?checks"])
async def _resume_stock(ctx):
    ctx.before("stock checks", stock.table()["state"])
    service.resume()
    ctx.after("allowed")
    return "Stock checks can run again. Text check stock now to start one."


@command("matches", action="carts.view", topic="products", help="matches: products not yet matched to the store's menu",
         say=[r"(?:show |list )?(?:the )?(?:product |unmatched |missing )*(?:matches|products to match|unmatched)(?: to (?:do|review))?", r"unmatched products"])
async def _matches(ctx):
    rows = [r for r in stock.table()["rows"] if not r["match"]]
    return [f"{r['name']} ({r['brand']}, {r['format']}): {len(r['candidates'])} possible" for r in rows] or "Every product is matched."


def _item(c: dict[str, Any]) -> str:
    return ", ".join(str(c[k]) for k in ("brand", "name", "size") if c.get(k)) or c["key"]


@command("match", action="carts.change", topic="products", help="match LA Baker: pick which item on the store's menu it is", fields=PRODUCT, say=[r"match (?P<product>.+)"])
async def _match(ctx, product=None):
    p = find.product(ctx)
    row = next((r for r in stock.table()["rows"] if r["id"] == p["id"]), None)
    if not row:
        raise TeamError(404, f"{p['name']} isn't sold any more.")
    if row["match"]:
        now = f"matched to {_item({**(row['match']['item'] or {}), 'key': row['match']['key']})}" if row["match"]["key"] else "marked as not at the store"
        return f"{p['name']} is {now}. To clear that, text: unmatch {p['name']}"
    key = ctx.chosen("item") or ctx.pick("item", f"Which one is {p['name']} ({p['format']})?", [*((c["key"], _item(c)) for c in row["candidates"][:8]), ("none", "None of these"), ("skip", "Leave it for later")])
    if key == "skip":
        return "Left as it was."
    ctx.before(f"match of {p['name']}", "not matched")
    if not stock.set_match(p["id"], None if key == "none" else key, ctx.admin["name"]):
        raise TeamError(409, "That item isn't on the menu any more. Pick another.")
    ctx.after("not at the store" if key == "none" else ctx.parts["item"]["label"])
    return f"{p['name']} is {'marked as not at the store' if key == 'none' else 'matched'}: {STOCK[stock.get(p['id'])['status']]}."


@command("unmatch", action="carts.change", topic="products", fields=PRODUCT, say=[r"(?:unmatch|reject (?:the )?match (?:of |for )?) ?(?P<product>.+)"])
async def _unmatch(ctx, product=None):
    p = find.product(ctx)
    m = next((r["match"] for r in stock.table()["rows"] if r["id"] == p["id"]), None)
    if not m or not m["key"]:
        return f"{p['name']} isn't matched."
    ctx.confirm(f"Mark {p['name']} as not at the store? It can't be ordered until it's matched again.")
    ctx.before(f"match of {p['name']}", _item({**(m["item"] or {}), "key": m["key"]}))
    stock.set_match(p["id"], None, ctx.admin["name"])
    ctx.after("not at the store")
    return f"{p['name']} is marked as not at the store."


# ------------------------------------------------------------ order hours (owners)

def _hours_text(s: dict[str, Any]) -> list[str]:
    days = "every day" if s["days"] is None else ", ".join(pilot.DAYS[d] for d in s["days"])
    return [f"Orders: {pilot._clock(s['open'])} to {pilot._clock(s['close'])}, {days}" if s["open"] else f"Orders: any time, {days}",
            f"Daily cap: {s['daily_cap']}" if s["daily_cap"] else "Daily cap: none"]


def _set_hours(ctx: Ctx, **change: Any) -> list[str]:
    now = pilot.settings()
    new = {**now, **change}
    if any(change[k] is None for k in change if now[k] is not None):  # it takes a limit away
        ctx.confirm(f"Change this? Now: {'. '.join(_hours_text(now))}. New: {'. '.join(_hours_text(new))}.")
    ctx.before("order hours", now)
    s = _tried(pilot.save, new["open"], new["close"], new["days"], new["daily_cap"])
    ctx.after(s)
    return _hours_text(s)


@command("hours", action="pilot.settings", topic="hours", help="hours: when Val takes orders, and the daily cap", say=[r"(?:show |what are )?(?:the |our )?(?:order |opening )?hours"])
async def _hours(ctx):
    return [*_hours_text(pilot.settings()), pilot.problem() or "Val is taking orders now."]


def _time(ref: str) -> str:
    ref = ref.strip().lower().replace("noon", "12pm")
    m = re.fullmatch(r"(\d{1,2})(?::(\d\d))? ?(am|pm)?", ref)
    if not m or (int(m[1]) > 12 if m[3] else not m[2]):
        raise TeamError(400, "Send times like 9am and 9:30pm.")
    h = int(m[1]) % 12 + (12 if m[3] == "pm" else 0) if m[3] else int(m[1])
    return f"{h:02d}:{m[2] or '00'}"


@command("set hours", action="pilot.settings", topic="hours", help="set hours 9am to 9pm (or: clear hours)", fields={"open": "like 9am", "close": "like 9pm"},
         say=[r"(?:set |change )?(?:the )?(?:order )?hours (?:to |from |are )?(?P<open>\d[\d:]* ?(?:am|pm)?|noon) ?(?:to|-|–|until) ?(?P<close>\d[\d:]* ?(?:am|pm)?|noon)"])
async def _set_open(ctx, open=None, close=None):
    return _set_hours(ctx, open=_time(find.need(ctx, "open", "Opening at what time?")), close=_time(find.need(ctx, "close", "Closing at what time?")))


@command("clear hours", action="pilot.settings", topic="hours", say=[r"(?:clear|remove|turn off) (?:the )?(?:order )?hours"])
async def _clear_hours(ctx):
    return _set_hours(ctx, open=None, close=None)


@command("set days", action="pilot.settings", topic="hours", help="set days Mon to Sat (or: every day)", fields={"days": "day names, or every day"}, say=[r"(?:set |change )?(?:the )?(?:order )?days (?:to )?(?P<days>.+)"])
async def _days(ctx, days=None):
    said = find.need(ctx, "days", "Which days?").lower()
    if re.search(r"every ?day|all", said):
        return _set_hours(ctx, days=None)
    short = [d[:3].lower() for d in pilot.DAYS]
    named = [short.index(w[:3]) for w in re.findall(r"[a-z]+", said) if w[:3] in short]
    if len(named) == 2 and re.search(r"-|–| to | through ", said):
        named = [(named[0] + i) % 7 for i in range((named[1] - named[0]) % 7 + 1)]
    return _set_hours(ctx, days=sorted(set(named)))


@command("set cap", action="pilot.settings", topic="hours", help="set cap 40: most orders in a day (or: clear cap)", fields={"cap": "a number, or none"},
         say=[r"(?:set |change )?(?:the )?(?:daily |order )*cap (?:to |at )?(?P<cap>\d+|none)", r"(?P<cap>clear|remove)(?: the)?(?: daily| order)* cap"])
async def _cap(ctx, cap=None):
    cap = find.need(ctx, "cap", "How many orders a day?")
    return _set_hours(ctx, daily_cap=None if cap.lower() in ("none", "clear", "remove") else find.number(cap))


# ------------------------------------------------------------ the approved admin numbers (owners)

def _admin_state(a: dict[str, Any] | None) -> dict[str, Any] | None:
    return a and {k: a.get(k) for k in ("name", "phone", "role")}


@command("team", action="admins.manage", topic="team", help="team: who has admin access", say=[r"(?:show |list )?(?:the )?(?:team|admins|staff)(?: list)?"])
async def _team(ctx):
    return [f"{a['name']}, {support.us_phone(a['phone'])}, {a['role']}" for a in admins.all_admins(strict=True)]


@command("add admin", action="admins.manage", topic="team", help="add admin Sam 602 555 0102 as staff", fields={"name": "their name", "phone": "their mobile number", "role": "staff or owner"},
         say=[r"add (?:an? |new )*(?:admin|team member|teammate|staff|owner) (?P<name>[^\d,(+]+?),? (?P<phone>\+?[\d(][\d() .\-]{8,}\d)(?:,? (?:as )?(?:an? )?(?P<role>staff|owner))?"])
async def _add_admin(ctx, name=None, phone=None, role=None):
    name, phone = find.need(ctx, "name", "What's their name?"), find.need(ctx, "phone", "What's their mobile number?")
    role = (role or "staff").lower()
    if not admins.phone10(phone):
        raise TeamError(400, "Enter a 10-digit US mobile number.")
    ctx.confirm(f"Give {name} at {support.us_phone(phone)} admin access as {role}?")
    ctx.before(f"admin {name}", None)
    a = _tried(admins.add, phone, name, role, by=ctx.admin["phone"])
    ctx.after(_admin_state(a))
    return f"{a['name']} is on the team as {a['role']}. To use admin by text they first set a PIN on the dashboard, under Text PIN."


@command("change role", action="admins.manage", topic="team", help="make Sam an owner (or staff)", fields={"person": "who on the team", "role": "staff or owner"},
         say=[r"make (?P<person>.+?) (?:an? )?(?P<role>owner|staff)", r"(?:change|set) (?P<person>.+?)(?:'s?)? role to (?P<role>owner|staff)"])
async def _role(ctx, person=None, role=None):
    a, role = find.teammate(ctx, "person"), find.need(ctx, "role", "Staff or owner?").lower()
    if a["role"] == role:
        return f"{a['name']} is already {role}."
    ctx.confirm(f"Change {a['name']} from {a['role']} to {role}?")
    ctx.before(f"admin {a['name']}", _admin_state(a))
    ctx.after(_admin_state(_tried(admins.set_role, a["phone"], role)))
    return f"{a['name']} is {role} now."


@command("remove admin", action="admins.manage", topic="team", help="remove admin Sam: ends their access", fields={"person": "who on the team"},
         say=[r"(?:remove|delete) (?:the )?(?:admin|team member|teammate|staff|owner) (?P<person>.+)", r"(?:remove|take) (?P<person>.+?) (?:from|off) the team"])
async def _remove_admin(ctx, person=None):
    a = find.teammate(ctx, "person")
    ctx.confirm(f"End {a['name']}'s admin access, by text and on the dashboard?")
    ctx.before(f"admin {a['name']}", _admin_state(a))
    _tried(admins.remove, a["phone"])
    ctx.after(None)
    return f"{a['name']} no longer has admin access."
