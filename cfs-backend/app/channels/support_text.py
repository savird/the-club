"""The team's texts about support calls, who they ring, and anyone's cart (commands for admin_text.py)."""
import json
from typing import Any

from pydantic import ValidationError

from app import stock
from app.agent import shop
from app.channels import admin_find as find
from app.channels import sms_bridge, support
from app.channels.admin_text import Ctx, command
from app.channels.team import TeamError
from app.store import accounts, admins, call_log, cart_store, guests, shifts

ME = r"(?:i'?m|i am)"


def _on() -> str:
    return ", ".join(p["name"] for p in shifts.on_shift()) or "nobody"


@command("working", action="calls.handle", topic="calls", help="I'm working: support calls ring this phone",
         say=[rf"working|{ME} (?:working|on|here|on shift|back)(?: now| today)?|(?:clocking|checking) in|on shift|go(?:ing)? online"])
async def _working(ctx):
    ctx.before("on support", _on())
    said = support.go_on(ctx.admin)
    ctx.after(_on())
    return said


@command("off", action="calls.handle", topic="calls", help="off: stop support calls to this phone",
         say=[rf"off|{ME} (?:off|sick|done|not working|leaving)(?: now| today)?|(?:clocking|checking) out|go(?:ing)? offline"])
async def _off(ctx):
    ctx.before("on support", _on())
    said = support.go_off(ctx.admin)
    ctx.after(_on())
    return said


# "hand off to Sam" is you; "swap Alex for Sam" is someone else (they're sick and can't text)
@command("swap", action="calls.handle", topic="calls", help="hand off to Sam (or: swap Alex for Sam): they take over support calls",
         fields={"off": "who stops (leave out for the person texting)", "on": "who takes over"},
         say=[r"hand(?:ing)? ?off to (?P<on>.+)", r"swap (?P<off>.+?) (?:for|with) (?P<on>.+)", rf"(?:{ME} (?:sick|off|leaving),? )?(?P<on>.+?) is covering(?: for (?:me|(?P<off>.+)))?"])
async def _swap(ctx, off=None, on=None):
    leaving = find.teammate(ctx, "off") if off else ctx.admin
    taking = find.teammate(ctx, "on")
    if not admins.can(taking, "calls.handle"):
        raise TeamError(400, f"{taking['name']} can't take support calls.")
    ctx.before("on support", _on())
    said = support.hand_off(leaving, taking, by=ctx.admin)
    ctx.after(_on())
    return said


async def _shift_for(ctx: Ctx, on: bool) -> str:
    a = find.teammate(ctx, "person")
    ctx.before("on support", _on())
    support.change_shift(ctx.admin, **{"on" if on else "off": a["phone"]})
    ctx.after(_on())
    return support.on_now()


@command("put on support", action="calls.handle", topic="calls", help="put Sam on support (or: take Sam off support)", fields={"person": "who on the team"}, say=[r"put (?P<person>.+) on (?:support|shift|calls)"])
async def _put_on(ctx, person=None):
    return await _shift_for(ctx, True)


@command("take off support", action="calls.handle", topic="calls", fields={"person": "who on the team"}, say=[r"take (?P<person>.+) off (?:support|shift|calls)"])
async def _take_off(ctx, person=None):
    return await _shift_for(ctx, False)


@command("shift", action="calls.view", topic="calls", help="shift: who support calls ring now", say=[r"(?:show )?(?:the )?shift", r"who'?s (?:on|working)(?: now| support| shift)?", r"who is (?:on|working)(?: now| support| shift)?"])
async def _shift(ctx):
    return support.on_now()


@command("callbacks", action="calls.view", topic="calls", help="callbacks: who is waiting for a call back",
         say=[r"(?:show )?(?:the )?(?:call ?-?backs|missed calls)", r"calls to (?:return|follow up)", r"who(?:'s| is) waiting(?: for a call(?: back)?)?", r"who needs a call(?: back)?"])
async def _callbacks(ctx):
    return [f"{support.who(c)}: {support.WHY[c['status']]}" for c in support.waiting()] or "Nobody is waiting for a call back."


@command("calls", action="calls.view", topic="calls", help="calls: the latest calls", say=[r"(?:show |list )?(?:me )?(?:the |all |recent |latest )*calls"])
async def _calls(ctx):
    return [f"{support.who(c)}: {c['status']}{', handled' if c['resolved'] else ''}" for c in call_log.all_calls()[:40]] or "No calls yet."


def _find_call(ctx: Ctx, pool: list[dict[str, Any]]) -> dict[str, Any] | None:
    """The call a name, number or cart code means, among these; None when none of them is it."""
    cid = ctx.chosen("call")
    if not cid:
        ref = find.bare(find.need(ctx, "call", "Whose call? Send a name or number."))
        d = admins.phone10(ref)
        fits = [c for c in pool if (d and c["phone"].endswith(d)) or (not d and ref.lower() in support.who(c).lower())]
        if not fits:
            return None
        cid = ctx.pick("call", "Which call?", [(c["id"], f"{support.who(c)}, {support.WHY.get(c['status'], c['status'])}") for c in fits])
    return call_log.get(cid)


@command("call back", action="calls.handle", topic="calls", help="call back Idris: rings them, then whoever is on support", fields={"call": "a name, number or cart code"},
         say=[r"(?:call|ring|phone)(?: back)? (?P<call>.+?)(?: back)?"])
async def _call_back(ctx, call=None):
    c = None if ctx.chosen("member") else _find_call(ctx, support.waiting())
    if c:
        who, target = support.who(c), {"call": c["id"]}
    else:
        ctx.parts.setdefault("member", call)
        m = find.member(ctx)
        who, target = find.member_label(m), {"member": m["id"]}
    ctx.confirm(f"Call {who} now? Their phone rings, then support's.")
    ctx.before(f"call to {who}", support.WHY[c["status"]] if c else "no call waiting")
    r = support.call_back(**target, origin=sms_bridge.state["public_url"])
    ctx.after("called back")
    return r["message"]


@command("handled", action="calls.handle", topic="calls", help="handled Idris: that call is dealt with", fields={"call": "a name, number or cart code"},
         say=[r"(?:mark )?(?:call )?(?:handled|resolved) (?:the call from |call from )?(?P<call>.+)", r"mark (?:the call from |call from )?(?P<call>.+?)(?:'s?)?(?: call)?(?: as)? (?:handled|resolved)"])
async def _handled(ctx, call=None):
    return _set_handled(ctx, support.waiting(), True)


@command("reopen call", action="calls.handle", topic="calls", fields={"call": "a name, number or cart code"}, say=[r"reopen (?:the )?call (?:from |with |for )?(?P<call>.+)", r"reopen (?P<call>.+?)(?:'s?)? call"])
async def _reopen(ctx, call=None):
    return _set_handled(ctx, [c for c in call_log.all_calls() if c["resolved"]], False)


def _set_handled(ctx: Ctx, pool: list[dict[str, Any]], resolved: bool) -> str:
    if not (c := _find_call(ctx, pool)):
        raise TeamError(404, "No call like that is " + ("waiting." if resolved else "marked handled."))
    ctx.before(f"call from {support.who(c)}", {"handled": c["resolved"]})
    ctx.after({"handled": support.set_handled(c["id"], resolved)["resolved"]})
    return f"{support.who(c)} is {'marked handled' if resolved else 'back in the queue'}."


# ------------------------------------------------------------ carts

@command("open carts", action="carts.view", topic="carts", help="open carts: everyone with something in their cart", say=[r"(?:show |list )?(?:me )?(?:the |all )?(?:open |live )?carts", r"who has (?:a|an open) cart"])
async def _open_carts(ctx):
    from app.api import guests as guests_api
    from app.channels.admin_commands import _money, _overview, _worth

    row = lambda name, lines: f"{name}: {sum(l['qty'] for l in lines)} items, {_money(_worth(lines))}"  # noqa: E731
    out = [row(accounts.name(m), m["cart"]["lines"]) for m in _overview(ctx)["members"] if m["cart"]["lines"]]
    # guests who called lately, as the dashboard's Calls page lists them
    out += [row(f"Guest {g['code']}", g["cart"]["lines"]) for g in guests_api.team_guests("", ctx.admin)["guests"] if g["cart"]["lines"] and not g["member"]]
    return out or "No open carts."


@command("cart", action="carts.view", topic="carts", help="cart Idris (or a guest's code, cart K7PMQ4): what's in it", fields={"cart": "whose cart: a name, phone, or 6-character code"},
         say=[r"(?:show |find |what's in )?(?:me )?(?:the )?cart(?: (?:for |of )?(?P<cart>.+))?", r"(?:show |find |what's in |what is in )?(?:me )?(?P<cart>(?!(?:add|put|remove|delete|take|set|change|make|check ?out|place) |.* (?:in|into|to|from|on|onto|out of|off|for|with) )\S+(?: \S+){0,3}?)(?:'s|') (?:cart|bag|basket)"])
async def _cart(ctx, cart=None):
    cid, name = find.cart(ctx)
    return [f"{name[0].upper()}{name[1:]} has:", support.cart_text(cid)]


QTY = r"\d{1,3}|an?|one|two|three|four|five|six|seven|eight|nine|ten"
CART = {"product": "the product, as they said it", "cart": "whose cart: a name, phone, or 6-character code; leave out for the caller they're talking to"}


def _change(ctx: Ctx, cid: str, name: str, op: str, pid: str, qty: int) -> str:
    ctx.before(name, support.cart_text(cid))
    try:
        support.change_cart(cid, op, pid, qty)
    except TeamError as e:
        said = {"out_of_stock": "is out of stock", "unknown": "is not confirmed in stock"}.get(stock.get(pid)["status"])
        if e.status != 409 or not said:
            raise
        product = shop.BY_ID[pid]["name"]
        raise TeamError(409, f"{product} {said}, so nothing was changed. If it's on the shelf, text: mark {product} in stock") from e
    ctx.after(support.cart_text(cid))
    return f"{name[0].upper()}{name[1:]} has:\n{support.cart_text(cid)}"


@command("add", action="carts.change", topic="carts", help="add 2 LA Baker to Idris's cart (or to K7PMQ4; no name needed while you're on the phone with them)", fields={"qty": "how many", **CART},
         say=[rf"(?:add|put) (?:(?P<qty>{QTY})(?: ?x)? )?(?:of )?(?P<product>.+) (?:to|into|in|on) (?P<cart>.+)", rf"add (?:(?P<qty>{QTY})(?: ?x)? )?(?:of )?(?P<product>.+)"])
async def _add(ctx, qty=None, product=None, cart=None):
    n = find.number(qty, 1)
    if not 1 <= n <= 50:
        raise TeamError(400, "How many? Between 1 and 50.")
    cid, name = find.cart(ctx)
    p = find.product(ctx, describe=True)
    return f"Added {n} x {p['name']} to {name}. {_change(ctx, cid, name, 'add', p['id'], n)}"


def _remove_from(ctx: Ctx, cid: str, name: str, p: dict[str, Any]) -> str:
    n = next(l["qty"] for l in cart_store.lines(cid) if l["id"] == p["id"])
    ctx.confirm(f"Remove all {n} x {p['name']} from {name}?" if n > 1 else f"Remove {p['name']} from {name}?")
    return f"Removed {p['name']} from {name}. {_change(ctx, cid, name, 'remove', p['id'], 0)}"


@command("set", action="carts.change", topic="carts", help="set LA Baker to 3 in Idris's cart", fields={"qty": "how many there should be", **CART},
         say=[rf"(?:set|change|make) (?P<product>.+) to (?P<qty>{QTY}|zero|0) (?:in|on|for) (?P<cart>.+)", rf"(?:set|change|make) (?P<product>.+) to (?P<qty>{QTY}|zero|0)"])
async def _set(ctx, qty=None, product=None, cart=None):
    n = find.number(find.need(ctx, "qty", "How many should there be?"))
    if n > 50:
        raise TeamError(400, "How many? Between 0 and 50.")
    cid, name = find.cart(ctx)
    p = find.product(ctx, in_cart=cid)
    return _change(ctx, cid, name, "set", p["id"], n) if n else _remove_from(ctx, cid, name, p)


@command("remove", action="carts.change", topic="carts", help="remove LA Baker from Idris's cart", fields=CART,
         say=[r"(?:remove|delete|take) (?P<product>.+) (?:from|out of|off) (?P<cart>.+)", r"remove (?P<product>.+)"])
async def _remove(ctx, product=None, cart=None):
    cid, name = find.cart(ctx)
    return _remove_from(ctx, cid, name, find.product(ctx, in_cart=cid))


# ------------------------------------------------------------ help with signing up

@command("signup details", action="calls.handle", topic="calls", help="details K7PMQ4 name Dana Test (or email, mobile): suggest it on a guest's sign-up screen",
         fields={"code": "the guest's 6-character cart code", "what": "name, email or mobile", "value": "what to suggest"},
         say=[r"(?:sign-?up )?details (?:for )?(?P<code>\w{6}):? (?P<what>name|email|mobile|phone):? (?P<value>.+)"])
async def _details(ctx, code=None, what=None, value=None):
    from fastapi import HTTPException
    from fastapi.responses import JSONResponse

    from app.api import guests as guests_api

    code, value = find.need(ctx, "code", "What's the code on their screen?"), find.need(ctx, "value", "What should it say?")
    what = {"phone": "mobile"}.get((what or "").lower(), (what or "").lower())
    if what not in ("name", "email", "mobile"):  # passwords, bank details, IDs and birthdays are only typed by the customer
        raise TeamError(400, "You can suggest a name, email or mobile. They type everything else themselves.")
    try:
        req = guests_api.Details(**{what: value})
    except ValidationError:
        raise TeamError(400, f"That doesn't look like a {what}.") from None
    g = guests.by_code(code)
    ctx.before(f"sign-up details for {code.upper()}", (g or {}).get("details") or None)
    try:
        out = guests_api.team_details(code, req, ctx.admin)
    except HTTPException as e:
        raise TeamError(e.status_code, e.detail) from None
    if isinstance(out, JSONResponse):  # the route's way of saying no
        raise TeamError(out.status_code, json.loads(out.body)["message"])
    after = out["guest"]["details"]
    ctx.after(after)
    return f"Their {what} is on cart {code.upper()}'s sign-up screen. They choose whether to use it."
