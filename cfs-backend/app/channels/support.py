"""Support shifts, call-backs and carts: what the team does, however they ask (text or dashboard)."""
import logging
import re
import time
from typing import Any

from app import stock
from app.agent import shop
from app.channels.team import TeamError
from app.store import accounts, admins, call_log, cart_codes, cart_store, guests, kv, shifts

log = logging.getLogger("val.support")

NEEDS_US = {"requested", "missed", "unanswered", "failed"}


def us_phone(p: str) -> str:
    d = admins.phone10(p)
    return f"({d[:3]}) {d[3:6]}-{d[6:]}" if d else p or "no number"


def text(admin: dict[str, Any], message: str) -> bool:
    """Text someone on the team. False if it didn't go out."""
    from app.channels import sms_bridge  # it imports the agent, which imports the calls

    try:
        sms_bridge._send(f"+1{admin['phone']}", message)
        return True
    except Exception as e:
        log.warning("couldn't text %s: %s", admin["name"], e)
        return False


# ------------------------------------------------------------ call-backs

def who(call: dict[str, Any]) -> str:
    """Who a call is with, for the team: a name and number, and a guest's cart code."""
    m = accounts.get(call.get("member"))
    name = " ".join(p for p in (m.get("first"), m.get("last")) if p) if m else "A guest"
    code = f", cart {call['guest']}" if call.get("guest") else ""
    return f"{name} {us_phone(call['phone'])}{code}"


def waiting() -> list[dict[str, Any]]:
    """Calls nobody has followed up yet, newest first, one per person."""
    seen: set[str] = set()
    out = []
    for c in call_log.all_calls():
        if c["phone"] in seen:
            continue
        seen.add(c["phone"])
        if c["status"] in NEEDS_US and not c["resolved"]:
            out.append(c)
    return out


WHY = {"requested": "asked for a call back", "missed": "called and nobody took it", "unanswered": "asked for a call but didn't pick up",
       "failed": "asked for a call, but it couldn't be placed"}


def needs_call_back(call: dict[str, Any]) -> None:
    """Pass the number to whoever is on support, once per call. If nobody is on, the next person to go
    on hears about it then (waiting()); it's in the dashboard's Calls list either way."""
    if call["via"] == "callback" or call["resolved"] or not kv.claim(f"club:calls:told:{call['id']}", 60 * 60 * 24):
        return
    told = [a["name"] for a in shifts.on_shift() if text(a, f"Call back needed. {who(call)} {WHY[call['status']]}. We told them the team will call.")]
    if told:
        call_log.update(call["id"], told=told)


def call_back(member: str | None = None, call: str | None = None, origin: str = "") -> dict[str, Any]:
    """Ring a member, or whoever a call in the queue came from, then someone on support. Following up on a call handles it."""
    from app.channels import rep_call  # it imports this module

    prev = call_log.get(call) if call else None
    m = accounts.get(member or (prev or {}).get("member"))
    phone = m["phone"] if m else (prev or {}).get("phone", "")
    if not phone:
        raise TeamError(400, "There's no phone number to call.")
    r = rep_call.place(phone=phone, member=m["id"] if m else None, guest=(prev or {}).get("guest"), via="callback", origin=origin)
    if not r["ok"]:
        if r["call"]:  # the original is still waiting in the queue; one entry is enough
            call_log.update(r["call"], resolved=True)
            raise TeamError(502, "The call couldn't be placed.")
        raise TeamError(409, r["message"])
    if prev:
        call_log.update(prev["id"], resolved=True)
    return r


def set_handled(cid: str, resolved: bool) -> dict[str, Any]:
    """Mark a call handled, or put it back in the queue."""
    if not (c := call_log.update(cid, resolved=resolved)):
        raise TeamError(404, "No such call.")
    return c


# ------------------------------------------------------------ shifts

def change_shift(by: dict[str, Any], on: str | None = None, off: str | None = None) -> None:
    """Turn someone's support calls on or off, by number. Both together is a hand-off: `on` takes `off`'s place."""
    everyone = shifts.people()
    a_on, a_off = (everyone.get(admins.phone10(p)) if p else None for p in (on, off))
    if (on and not a_on) or (off and not a_off) or not (a_on or a_off):
        raise TeamError(400, "That person isn't on the team list.")
    if a_on and a_off:
        hand_off(a_off, a_on, by=by)
        return
    shifts.change(on=a_on, off=a_off)
    other = a_on or a_off
    if other["phone"] != by["phone"]:
        text(other, f"{by['name']} {'put you on support. Support calls ring this phone now; press 1 to take one.' if a_on else 'took you off support. Support calls will not ring this phone.'}")


def go_on(admin: dict[str, Any]) -> str:
    already = shifts.is_on(admin)
    shifts.change(on=admin)
    said = f"You're {'already ' if already else ''}on, {admin['name']}. Support calls ring this phone; press 1 to take one. Text off when you're done."
    w = waiting()
    if w and not already:
        more = f"\nAnd {len(w) - 5} more on the dashboard." if len(w) > 5 else ""
        said += "\nWaiting for a call back:\n" + "\n".join(who(c) for c in w[:5]) + more
    return said


def go_off(admin: dict[str, Any]) -> str:
    if not shifts.is_on(admin):
        shifts.change(off=admin)  # even so: they may be the usual support number
        return f"You're off, {admin['name']}. Support calls won't ring this phone."
    shifts.change(off=admin)
    return f"You're off, {admin['name']}. Support calls won't ring this phone. {on_now()}"


def on_now() -> str:
    on = [p["name"] for p in shifts.on_shift()]
    return f"On support now: {', '.join(on)}." if on else "Nobody is on support now. To hand off, text: hand off to, then a name."


def hand_off(off: dict[str, Any], on: dict[str, Any], by: dict[str, Any]) -> str:
    """`on` takes `off`'s place. Whoever didn't ask for it is told by text."""
    if off["phone"] == on["phone"]:
        raise TeamError(400, "Pick someone else to take over.")
    shifts.change(on=on, off=off)
    w = len(waiting())
    if on["phone"] != by["phone"]:
        text(on, f"{by['name']} put you on support for {off['name']}. Support calls ring this phone now; press 1 to take one."
                 + ("" if not admins.get(on["phone"]) else  # only the team can text Val commands
                    (f" {w} waiting for a call back: text callbacks to see them." if w else "") + " Text off if you can't."))
    if off["phone"] != by["phone"]:
        text(off, f"{by['name']} put {on['name']} on support in your place. Support calls won't ring this phone.")
    return f"{on['name']} is on support now, and calls won't ring {'you' if off['phone'] == by['phone'] else off['name']}."


def teammate(ref: str) -> dict[str, Any]:
    """The person on the admin list a text names, by name or number."""
    ref = ref.strip().lower()
    team = [a for a in admins.all_admins() if admins.can(a, "calls.handle")]
    d = admins.phone10(ref)
    hits = [a for a in team if a["phone"] == d] if d else (
        [a for a in team if a["name"].lower() == ref] or [a for a in team if ref and a["name"].lower().startswith(ref)])
    if len(hits) == 1:
        return hits[0]
    if hits:
        raise TeamError(400, f"More than one person matches {ref.title()}: {', '.join(a['name'] for a in hits)}. Use the full name or the number.")
    raise TeamError(404, f"{ref.title() or 'That person'} isn't on the team list. An owner can add their number under Team on the dashboard.")


# ------------------------------------------------------------ carts

def current_call(admin: dict[str, Any]) -> dict[str, Any] | None:
    """The call this person is on right now."""
    return next((c for c in call_log.all_calls() if c.get("taken_by") == admin["phone"] and c["status"] == "connected" and not c.get("ended")
                 and time.time() - c["at"] < 60 * 60 * 4), None)


def open_code(code: str, admin: dict[str, Any]) -> dict[str, Any]:
    """The cart a code names, {"cart", "code", "expires"}, for a signed-in team member. Every lookup by code
    goes through here, so wrong guesses are counted however they're made. Raises TeamError."""
    who = admin["phone"]
    if cart_codes.limited(who) and not cart_codes.opened(who, code):
        raise TeamError(429, "Too many wrong codes. Wait 10 minutes, then try again.")
    found = cart_codes.find(code)
    if not found:
        cart_codes.missed(who)
        raise TeamError(404, f"No cart has the code {cart_codes.clean(code)[:12]}. Check it with them.")
    if found["expires"] <= time.time():
        raise TeamError(410, f"The code {found['code']} has expired. Ask them to tap Speak to someone again for a new one.")
    if not cart_codes.opened(who, code):
        cart_codes.opened(who, code, now=True)
    return found


def cart_named(code: str, admin: dict[str, Any]) -> tuple[str, str]:
    """(cart id, what to call it) for the code a guest or member read out. If a guest has joined since, it's
    their member cart."""
    found = open_code(code, admin)
    g = guests.get(found["cart"])
    return (g["member"] or g["id"]) if g else found["cart"], f"cart {found['code']}"


def callers_cart(admin: dict[str, Any]) -> tuple[str, str]:
    """The cart of whoever this person is on the phone with."""
    c = current_call(admin)
    if c and c.get("guest"):
        return cart_named(c["guest"], admin)
    if c and c.get("member"):
        return c["member"], f"{(accounts.get(c['member']) or {}).get('first', 'their')}'s cart"
    raise TeamError(400, "Whose cart? Add the 6-character code on their screen, like: add 2 gummies to K7PMQ4")


def change_cart(cart: str, op: str, pid: str, qty: int) -> None:
    p = shop.BY_ID.get(pid)
    if not p:
        raise TeamError(400, "No such product.")
    if op == "set" and qty <= 0:
        op = "remove"
    # more of something is an add too, whichever button it came from
    had = next((l["qty"] for l in cart_store.lines(cart) if l["id"] == pid), 0)
    want = had + qty if op == "add" else qty if op == "set" else 0
    if want > had and (why := stock.problem(pid, p["name"], want)):
        if stock.get_stock(pid)["status"] == "unknown":
            why += " We couldn't confirm it. If you have it, set it to in stock on the Stock page first."
        raise TeamError(409, why)
    cart_store.apply(cart, op, pid, qty, source="admin")


def cart_text(cart: str) -> str:
    lines = [f"{l['qty']} x {shop.BY_ID[l['id']]['name']}" for l in cart_store.lines(cart) if l["id"] in shop.BY_ID]
    return "\n".join(lines) or "The cart is empty."


def products(ref: str, among: list[str] | None = None) -> list[dict[str, Any]]:
    """Every product a text could mean, or the one it names exactly."""
    words = re.findall(r"[a-z0-9.]+", ref.lower())
    if not words:
        raise TeamError(400, "Which product?")
    pool = [shop.BY_ID[i] for i in among if i in shop.BY_ID] if among is not None else shop.CATALOG
    singular = [w[:-1] if len(w) > 3 and w.endswith("s") else w for w in words]
    hits = [p for p in pool if all(w in f"{p['name']} {p['brand']} {p['category']} {p['format']}".lower() for w in singular)]
    return [p for p in hits if p["name"].lower() == ref.strip().lower()] or hits


def product(ref: str, among: list[str] | None = None) -> dict[str, Any]:
    """The one product a text names. Never a guess: if more than one fits, it asks."""
    hits = products(ref, among)
    if len(hits) == 1:
        return hits[0]
    if not hits:
        raise TeamError(404, f"{'Nothing in that cart' if among is not None else 'No product'} matches “{ref.strip()}”.")
    more = f"\nand {len(hits) - 5} more" if len(hits) > 5 else ""
    raise TeamError(400, "Which one? Send it again with the full name:\n" + "\n".join(f"{p['name']} ({p['brand']}, {p['format']})" for p in hits[:5]) + more)
