"""The team's texts about support calls and callers' carts (commands for admin_text.py)."""
import re

from app.channels import support
from app.channels.admin_text import command
from app.channels.team import TeamError
from app.store import cart_codes, cart_store

CODE = rf"\s+(?:to|from|in|on|for)\s+(?:cart\s+)?([a-z0-9]{{{cart_codes.LENGTH}}})\s*[.!]?$"


@command("working", action="calls.handle", help="I'm working: support calls ring this phone",
         match=r"(i'?m|i am) (working|on|here|on shift|back)( now| today)?|(clocking|checking) in|on shift|go(ing)? online")
async def _working(a, args, text):
    return support.go_on(a)


@command("off", action="calls.handle", help="off: stop support calls to this phone",
         match=r"(i'?m|i am) (off|sick|done|not working|leaving)( now| today)?|(clocking|checking) out|go(ing)? offline")
async def _off(a, args, text):
    return support.go_off(a)


# "hand off to Sam" is you; "swap Alex for Sam" is someone else (they're sick and can't text)
@command("swap", action="calls.handle", help="hand off to Sam: they take your support calls (or: swap Alex for Sam)",
         match=r"hand(ing)? ?off to .+|.+ is covering( for me)?|(i'?m|i am) (sick|off|leaving),? .+ is covering( for me)?")
async def _swap(a, args, text):
    said = text.strip().rstrip(".! ").replace("\u2019", "'")
    if m := re.fullmatch(r"swap (.+?) (?:for|with) (.+)", said, re.I):
        off, on = m[1], m[2]
    elif m := re.fullmatch(r"hand(?:ing)? ?off to (.+)", said, re.I):
        off, on = "me", m[1]
    elif m := re.fullmatch(r"(?:(?:i'?m|i am) \w+,? )?(.+?) is covering(?: for me)?", said, re.I):
        off, on = "me", m[1]
    else:
        raise TeamError(400, "Who for whom? Like: hand off to Sam, or: swap Alex for Sam")
    me = lambda ref: a if ref.strip().lower() in ("me", "myself") else support.teammate(ref)  # noqa: E731
    return support.hand_off(me(off), me(on), by=a)


@command("shift", action="calls.view", help="shift: who support calls ring now", match=r"who'?s (on|working)( now)?")
async def _shift(a, args, text):
    return support.on_now()


@command("callbacks", action="calls.view", help="callbacks: who is waiting for a call back")
async def _callbacks(a, args, text):
    w = support.waiting()
    more = [f"And {len(w) - 10} more on the dashboard."] if len(w) > 10 else []
    return "\n".join([*(f"{support.who(c)}: {support.WHY[c['status']]}" for c in w[:10]), *more]) or "Nobody is waiting for a call back."


def _which(a, args: str) -> tuple[str, str, str]:
    """(the rest of the text, cart id, what to call the cart). No code means whoever they're on the
    phone with. A code that no cart has is an error, never a fall back to another cart."""
    if m := re.search(CODE, args, re.I):
        return args[: m.start()], *support.cart_named(m[1], a)
    return args, *support.callers_cart(a)


@command("add", action="carts.change", help="add 2 LA Baker to K7PMQ4: change a caller's cart (no code needed while you're on the phone with them)")
async def _add(a, args, text):
    rest, cart, name = _which(a, args)
    m = re.match(r"(\d{1,2})\s*x?\s+(.+)", rest.strip(), re.I)
    qty, ref = (int(m[1]), m[2]) if m else (1, rest)
    if not 1 <= qty <= 50:
        raise TeamError(400, "How many? Between 1 and 50.")
    p = support.product(ref)
    support.change_cart(cart, "add", p["id"], qty)
    return f"Added {qty} x {p['name']} to {name}. It has:\n{support.cart_text(cart)}"


@command("remove", action="carts.change", help="remove LA Baker from K7PMQ4")
async def _remove(a, args, text):
    rest, cart, name = _which(a, args)
    p = support.product(rest, among=[l["id"] for l in cart_store.lines(cart)])
    support.change_cart(cart, "remove", p["id"], 0)
    return f"Removed {p['name']} from {name}. It has:\n{support.cart_text(cart)}"


@command("cart", action="carts.view", help="cart K7PMQ4: what's in it")
async def _cart(a, args, text):
    cart, name = support.cart_named(args, a) if args else support.callers_cart(a)
    return f"{name[0].upper()}{name[1:]} has:\n{support.cart_text(cart)}"
