"""Which record a staff text means. Each of these returns the one that fits, asks when more than one does
(ctx.pick), or says there isn't one. Nothing here guesses, and nothing here changes anything."""
import re
from typing import Any

from app.agent import shop
from app.channels import support, team
from app.channels.admin_text import Ctx, Pick
from app.channels.team import TeamError
from app.store import accounts, admins, cart_store, orders

STATUS = {"confirmed": "to pack", "packed": "packed", "out": "out for delivery", "delivered": "delivered", "canceled": "canceled"}
ACTIVE = ("confirmed", "packed", "out")
_NUMBERS = {w: i for i, w in enumerate("zero one two three four five six seven eight nine ten".split())} | {"a": 1, "an": 1, "none": 0}


def need(ctx: Ctx, field: str, question: str) -> str:
    """This part as they typed it, asking for it when it's missing."""
    v = ctx.parts.get(field)
    if not v:
        raise Pick(field, question)
    return v["label"] if isinstance(v, dict) else str(v)


def number(ref: str | None, default: int | None = None) -> int:
    ref = str(ref or "").strip().lower()
    if not ref and default is not None:
        return default
    n = _NUMBERS.get(ref, int(ref) if re.fullmatch(r"\d{1,4}", ref) else None)
    if n is None:
        raise TeamError(400, "How many? Use a number.")
    return n


def bare(ref: str) -> str:
    """"Idris's cart" and "the cart K7PM" name Idris and K7PM."""
    ref = re.sub(r"^(?:the )?(?:member|client|customer|guest)?\s*(?:cart )?", "", ref.strip(), flags=re.I)
    return re.sub(r"(?:'s|(?<=s)')?(?: (?:cart|bag|basket))?$", "", ref, flags=re.I).strip()


# ---------- orders

def order_name(o: dict[str, Any]) -> str:
    return accounts.name(o.get("customer")) or "Guest"


def order_line(o: dict[str, Any]) -> str:
    paid = "" if orders.payable(o) else ", not paid"
    driver = f", {o['driver']['name']}" if o.get("driver") else ""
    return f"{o['id']} {order_name(o)}: {STATUS[o['status']]}{paid}{driver}. {o['day']} {o['slot']}".strip()


def order(ctx: Ctx, among: tuple[str, ...] = ACTIVE) -> dict[str, Any]:
    """By number, or by whose it is ("Idris's order"): then only their orders at one of the `among` steps."""
    oid = ctx.chosen("order")
    if not oid:
        ref = need(ctx, "order", "Which order? Send its number.")
        if m := re.search(r"\d{3,6}", ref):
            oid = f"VL-{m[0]}"
        else:
            who = re.sub(r"(?:'s|')? (?:order|delivery)$", "", bare(ref), flags=re.I)
            people = _members(who)
            theirs = [o for p in people for o in orders.of(p["id"]) if o["status"] in among]
            if not theirs:
                raise TeamError(404, f"I can't find an order for “{who}” to do that with. Use the order number.")
            oid = ctx.pick("order", "Which order?", [(o["id"], order_line(o)) for o in theirs])
    if not (o := orders.get(oid)):
        raise TeamError(404, f"There's no order {oid}.")
    return o


# ---------- people and carts

def member_label(m: dict[str, Any]) -> str:
    return f"{accounts.name(m)}, {m['phone']}"


def _members(ref: str) -> list[dict[str, Any]]:
    from app.api import admin  # the dashboard's own search

    found = admin.find_members(ref)
    if len(found) == 1 and not re.search(r"[\d@]", ref):  # one person's username can be another's name: that's two people
        found += [m for m in accounts.recent(admin.SEARCHED) if m["id"] != found[0]["id"] and ref.lower() in accounts.name(m).lower().split()]
    whole = [m for m in found if accounts.name(m).lower() == ref.lower()]
    # "Ann" isn't Joanna when there's an Ann
    words = [m for m in found if ref.lower() in (*accounts.name(m).lower().split(), m["id"].lower(), (m.get("username") or "").lower())]
    return whole or words or found


def member(ctx: Ctx, field: str = "member", question: str = "Which client? Send a name, phone or email.") -> dict[str, Any]:
    mid = ctx.chosen(field)
    if not mid:
        ref = bare(need(ctx, field, question))
        found = _members(ref)
        if not found:
            raise TeamError(404, f"No client matches “{ref}”.")
        mid = ctx.pick(field, "Which one?", [(m["id"], member_label(m)) for m in found])
    if not (m := accounts.get(mid)):
        raise TeamError(404, "That account is gone.")
    return m


def cart(ctx: Ctx, field: str = "cart") -> tuple[str, str]:
    """(cart id, what to call it): a member's by name, a guest's by code, or the caller's when nobody is named."""
    cid = ctx.chosen(field)
    if not cid:
        said = str(ctx.parts.get(field) or "")
        ref = bare(said)
        if ref.lower() in ("", "their", "the", "this", "my caller", "caller", "them"):
            return support.callers_cart(ctx.admin)
        code = re.sub(r"[\s-]", "", ref).upper()
        codelike = bool(re.fullmatch(r"[A-Z0-9]{6}", code))
        # Names first: a name tried as a code would count as a wrong guess (support.cart_named limits those).
        options = [] if codelike and re.search(r"\d", code) else [(f"member:{m['id']}", f"{accounts.name(m)}'s cart, {m['phone']}") for m in _members(ref)]
        if not options and codelike:
            cid = f"code:{code}"
            ctx.parts[field] = {"id": cid, "label": code}
        elif not options:
            raise TeamError(404, f"No client matches “{ref}”.")
        else:
            cid = ctx.pick(field, "Whose cart?", options)
    kind, _, ref = cid.partition(":")
    if kind == "code":
        return support.cart_named(ref, ctx.admin)
    if not (m := accounts.get(ref)):
        raise TeamError(404, "That account is gone.")
    return m["id"], f"{accounts.name(m)}'s cart"


# Words that say how good or where a product is, not which one.
_FILLER = r"\b(?:the|our|best|top|good|great|nice|on (?:the )?shelf|in stock|available|we have|something|that|for|to|helps?|with)\b"
_EFFECTS = {"sleepy": r"sleep(?:y|ing)?|bedtime", "relaxed": r"relax(?:ed|ing)?", "calm": r"calm(?:ing)?", "energetic": r"energy|energetic|energizing", "creative": r"creative|creativity", "happy": r"happy"}
_KINDS = {"gumm": r"gumm(?:y|ies)", "vape": r"vapes?", "pre-roll": r"pre-?rolls?|joints?", "flower": r"flower", "edible": r"edibles?", "drink": r"drinks?", "chocolate": r"chocolates?",
          "concentrate": r"concentrates?", "topical": r"topicals?"}

_EATEN = ("gumm", "drink", "chocolate")  # a flower can be called Gummiez

def said_product(ref: str) -> str:
    """"the pink lemonade ones" is pink lemonade."""
    return re.sub(r" ones?$", "", re.sub(r"^(?:(?:of|the|some|a|an|all) )+", "", ref.strip(), flags=re.I), flags=re.I)


def _named(ref: str, among: list[str] | None = None) -> list[dict[str, Any]]:
    plain = " ".join(re.sub(_FILLER, " ", ref, flags=re.I).split())
    return support.products(ref, among) or (support.products(plain, among) if len(plain) > 2 else [])


def _described(ref: str) -> list[dict[str, Any]]:
    """"best sleep gummies on shelf": what's in stock, by kind and effect, in the order Val's own search gives.
    Empty unless every word is understood, so nothing they asked for is quietly dropped."""
    rest, effects, kinds = re.sub(_FILLER, " ", ref.lower()), [], []
    for words, into in ((_KINDS, kinds), (_EFFECTS, effects)):
        for word, said in words.items():
            rest, n = re.subn(rf"\b(?:{said})(?![\w-])", " ", rest)
            into += [word] * bool(n)
    if re.search(r"\w", rest) or not kinds or not effects:
        return []
    found = shop.search_catalog(query=" ".join(kinds), in_stock_only=True)
    is_a = lambda p: f"{p['name']} {p['category']} {p['format']}".lower()  # not its description: a flower can taste of chocolate  # noqa: E731
    return [p for p in found if set(effects) <= set(p["effects"]) and all(k in is_a(p) and (k not in _EATEN or p["category"] == "Edibles") for k in kinds)]


def known_product(ref: str) -> bool:
    """Whether this text could be the answer to "which product?"."""
    ref = said_product(ref)
    return len(ref) > 2 and bool(_named(ref) or _described(ref))


def product(ctx: Ctx, in_cart: str | None = None, describe: bool = False) -> dict[str, Any]:
    """By name. With `describe`, also by kind and effect ("sleep gummies"), which always asks which one."""
    pid = ctx.chosen("product")
    if not pid:
        ref = said_product(need(ctx, "product", "Which product?"))
        label = lambda p: (p["id"], f"{p['name']} ({p['brand']}, {p['format']})")  # noqa: E731
        found = _named(ref, None if in_cart is None else [l["id"] for l in cart_store.lines(in_cart)])
        if describe and len(found) != 1 and (fit := _described(ref)):
            raise Pick("product", "These are in stock. Which one?", [label(p) for p in fit])
        if not found:  # the rest of what they asked is kept, so the next text only has to name the product
            raise Pick("product", f"{'No product' if in_cart is None else 'Nothing in that cart'} matches “{ref}”. Which product is it? Send its name, or cancel.")
        pid = ctx.pick("product", "Which one?", [label(p) for p in found])
    return shop.BY_ID[pid]


# ---------- the team

def driver(ctx: Ctx, everyone: bool = False) -> dict[str, Any]:
    """Someone who can take an order; with `everyone`, any driver account, turned off ones too."""
    pool = team.list_drivers(ctx.admin) if everyone else team.drivers()
    did = ctx.chosen("driver")
    if not did:
        ref = re.sub(r"^driver |'s$", "", need(ctx, "driver", "Which driver?"), flags=re.I).lower()
        found = ([d for d in pool if d["name"].lower() == ref or (d.get("username") or "").lower() == ref]
                 or [d for d in pool if ref in d["name"].lower().split()]
                 or [d for d in pool if any(w.startswith(ref) for w in [d["name"].lower(), *d["name"].lower().split()])])
        if not found:
            raise TeamError(404, f"No driver matches “{ref.title()}”. Text drivers for the list.")
        did = ctx.pick("driver", "Which driver?", [(d["id"], ", ".join(x for x in (d["name"], d.get("username"), d.get("vehicle")) if x)) for d in found])
    if not (d := next((d for d in pool if d["id"] == did), None)):
        raise TeamError(404, "That driver isn't on the list any more.")
    return d


def teammate(ctx: Ctx, field: str) -> dict[str, Any]:
    """Someone on the approved admin list, by name or number."""
    phone = ctx.chosen(field)
    everyone = admins.all_admins(strict=True)
    if not phone:
        ref = need(ctx, field, "Who on the team?").strip().lower()
        if ref in ("me", "myself"):
            return ctx.admin
        d = admins.phone10(ref)
        found = [a for a in everyone if a["phone"] == d] if d else (
            [a for a in everyone if a["name"].lower() == ref] or [a for a in everyone if any(w.startswith(ref) for w in [a["name"].lower(), *a["name"].lower().split()])])
        if not found:
            raise TeamError(404, f"{ref.title()} isn't on the team list. An owner can add them.")
        phone = ctx.pick(field, "Who?", [(a["phone"], f"{a['name']}, {support.us_phone(a['phone'])}") for a in found])
    if not (a := next((a for a in everyone if a["phone"] == phone), None)):
        raise TeamError(404, "They aren't on the team list any more.")
    return a
