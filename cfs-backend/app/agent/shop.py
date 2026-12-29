"""Catalog, cart, bundle and limit logic. Every number the agent repeats comes from here."""
import re
from datetime import datetime, timedelta, timezone
from typing import TypedDict

from app import stock
from app.core.config import load

_ALL: list[dict] = load("catalog.json")
CATALOG = [p for p in _ALL if not p.get("retired")]  # what the shop sells today
BUNDLES: list[dict] = load("bundles.json")
LIMITS: dict = load("limits.json")
SETTINGS: dict = load("settings.json")
PROMOS: dict = load("promos.json")
BOX: dict = SETTINGS["box"]  # any BOX["size"] items take BOX["pct"]% off the member subtotal
BY_ID = {p["id"]: p for p in _ALL}  # retired products too: old orders still name them
AZ = timezone(timedelta(hours=-7))


class Line(TypedDict):
    id: str
    qty: int


def money(n: float) -> float:
    return round(n + 1e-9, 2)


def bundle_for(p: dict) -> dict | None:
    return next(
        (b for b in BUNDLES if b["brand"] == p["brand"] and b["category"] == p["category"] and b["format"] == p["format"]),
        None,
    )


def unit_price(p: dict, qty: int) -> float:
    """Bundle price once the minimum is met, else member price (same rule as the site)."""
    b = bundle_for(p)
    return b["price_each"] if b and qty >= b["min_qty"] else p["member_price"]


def product_view(p: dict) -> dict:
    b = bundle_for(p)
    keep = ("id", "brand", "house_brand", "name", "category", "strain_type", "format", "potency",
            "effects", "flavor", "retail_price", "member_price", "in_stock", "description")
    view = {k: p[k] for k in keep}
    view["in_stock"] = stock.is_in(p["id"])  # false when we can't confirm it: to shoppers that's out of stock
    view["bundle"] = {"min_qty": b["min_qty"], "price_each": b["price_each"]} if b else None
    return view


def search_catalog(query=None, category=None, effects=None, strain_type=None, brand=None,
                   format=None, max_price=None, in_stock_only=None) -> list[dict]:
    needle = (query or "").strip().lower()
    wanted = [e.lower() for e in (effects or [])]

    have = {pid for pid, s in stock.get_many([p["id"] for p in CATALOG]).items() if s["status"] == "in_stock"}

    def match(p: dict) -> bool:
        haystack = " ".join([p["name"], p["brand"], p["category"], p["strain_type"], p["format"],
                             p["description"], *p["flavor"], *p["effects"]]).lower()
        return all((
            not category or p["category"].lower() == category.lower(),
            not strain_type or p["strain_type"].lower() == strain_type.lower(),
            not brand or brand.strip().lower() in p["brand"].lower(),
            not format or format.lower() in p["format"].lower(),
            max_price is None or p["member_price"] <= max_price,
            not in_stock_only or p["id"] in have,
            not wanted or any(e in p["effects"] for e in wanted),
            not needle or all(word in haystack for word in needle.split()),
        ))

    hits = [p for p in CATALOG if match(p)]
    hits.sort(key=lambda p: (p["id"] not in have, not p["house_brand"], -p.get("rating", 0)))  # in stock, then house brands
    return [product_view(p) for p in hits]


def cart_view(cart: list[Line]) -> dict:
    items = []
    for line in cart:
        p = BY_ID.get(line["id"])
        if not p:
            continue
        each = unit_price(p, line["qty"])
        b = bundle_for(p)
        items.append({
            "id": p["id"], "name": p["name"], "brand": p["brand"], "format": p["format"], "qty": line["qty"],
            "retail_each": p["retail_price"], "member_each": p["member_price"], "price_each_charged": each,
            "bundle_applied": bool(b and line["qty"] >= b["min_qty"]), "line_total": money(each * line["qty"]),
        })
    retail = money(sum(i["retail_each"] * i["qty"] for i in items))
    before_box = money(sum(i["line_total"] for i in items))
    count = sum(i["qty"] for i in items)
    box_discount = money(before_box * BOX["pct"] / 100) if count >= BOX["size"] else 0.0
    subtotal = money(before_box - box_discount)
    return {
        "items": items,
        "item_count": count,
        "retail_value": retail,
        "member_price_total": before_box,
        "box": {"size": BOX["size"], "pct": BOX["pct"], "applied": box_discount > 0,
                "discount": box_discount, "items_to_go": max(0, BOX["size"] - count)} if BOX["pct"] else None,
        "member_savings": money(retail - subtotal),
        "delivery": "Free",
        "subtotal": subtotal,
        "note": f"Tax, a {SETTINGS['service_fee_pct']}% service fee and the driver tip are added at checkout.",
    }


def promo(code: str | None) -> str | None:
    """The promo code as it's written on orders, if it's one that works today."""
    c = (code or "").strip().upper()
    p = PROMOS.get(c)
    return c if isinstance(p, dict) and p.get("active") else None


def promo_pct(code: str | None) -> int:
    """What the code takes off, 0 if it isn't one that works. 100 makes the whole order free."""
    c = promo(code)
    return PROMOS[c]["pct"] if c else 0


def code_problem(code: str | None) -> str | None:
    """Why this working code can't pay for an order today, or None: without a bank, only a free order can be placed."""
    pct = promo_pct(code)
    if pct and pct < 100 and not SETTINGS["payments"]["bank_connected"]:
        return f"That code takes {pct}% off, and bank payment isn't available yet for the rest."
    return None


def _cents(n: float) -> int:
    return int(n * 100 + 0.5 + 1e-6)


def _pct(cents: int, pct: float) -> int:
    """A percentage of an amount in cents, half a cent rounding up. Whole numbers only, so it always matches the site."""
    return (cents * round(pct * 100) + 5000) // 10000


def pct_off(price: float, pct: float) -> float:
    return _pct(_cents(price), 100 - pct) / 100


def order_totals(cart: list[Line], *, subscribed: bool = False, tip: float = 0, code: str | None = None) -> dict:
    """What an order costs, line by line. The approved rule (PRICING.md); same maths as the site's lib/pricing.ts.

    member price, then the box discount, then Subscribe & Save, each off what's left. The service fee and tax
    are worked out on that, less what a promo code takes off. A 100% code makes everything $0, the tip included."""
    known = [(BY_ID[l["id"]], l["qty"]) for l in cart if l["id"] in BY_ID]
    retail = sum(_cents(p["retail_price"]) * q for p, q in known)
    member = sum(_cents(unit_price(p, q)) * q for p, q in known)
    box = _pct(member, BOX["pct"]) if sum(q for _, q in known) >= BOX["size"] else 0
    sub = _pct(member - box, SETTINGS["subscribe"]["pct"]) if subscribed else 0
    items = member - box - sub
    used, code_pct = promo(code), promo_pct(code)
    free = used if code_pct == 100 else None
    off = _pct(items, code_pct)
    due = items - off
    fee, tax, tip_c = (0, 0, 0) if free else (_pct(due, SETTINGS["service_fee_pct"]), _pct(due, SETTINGS["tax_rate"] * 100), _cents(tip))
    out = {"retail": retail, "member": member, "box": box, "subscribe": sub, "items": items, "promo_off": off,
           "service_fee": fee, "tip": tip_c, "tax": tax, "total": due + fee + tip_c + tax}
    return {**{k: v / 100 for k, v in out.items()}, "delivery": 0, "promo": free, "code": used, "code_pct": code_pct}


def box_offer(cart: list[Line]) -> dict:
    """The Box: mix and match any BOX["size"] items for BOX["pct"]% off. Replaces per-brand bundles."""
    count = sum(l["qty"] for l in cart)
    if not BOX["pct"]:
        return {"offer": None, "note": "There is no Box discount right now."}
    return {
        "offer": f"Any {BOX['size']} items in one order take {BOX['pct']}% off the member subtotal. Mix and match any products.",
        "size": BOX["size"], "pct": BOX["pct"], "items_in_cart": count,
        "applied": count >= BOX["size"], "items_to_go": max(0, BOX["size"] - count),
    }


def _grams(p: dict, qty: int) -> float:
    pack = re.search(r"(\d+)\s*×\s*([\d.]+)\s*g", p["format"])
    if pack:
        return int(pack[1]) * float(pack[2]) * qty
    single = re.search(r"([\d.]+)\s*g\b", p["format"])
    return float(single[1]) * qty if single else 0.0


def _limit_grams(cart: list[Line]) -> tuple[float, float]:
    """(total grams toward the ounce, grams of concentrate and vape oil)."""
    total = concentrate = 0.0
    for line in cart:
        p = BY_ID.get(line["id"])
        if not p or p["category"] not in ("Flower", "Pre-rolls", "Concentrates", "Vapes"):
            continue
        g = _grams(p, line["qty"])
        total += g
        if p["category"] in ("Concentrates", "Vapes"):
            concentrate += g
    return total, concentrate


def _g(x: float) -> str:
    return f"{x:g}"


def limit_problem(cart: list[Line], subscribed: bool = False) -> str | None:
    """Why this cart can't be one order, or None. Arizona's adult-use limit (1 oz in total, no more than 5 g
    of it concentrate), then Val's own limit on the products in an order, before the service fee and tax."""
    total, concentrate = _limit_grams(cart)
    if concentrate > LIMITS["concentrate_grams"]:
        return (f"It has {_g(concentrate)} g of concentrate and vape oil, and Arizona allows "
                f"{_g(LIMITS['concentrate_grams'])} g per order.")
    if total > LIMITS["total_grams"]:
        return f"It comes to {_g(total)} g, and Arizona allows 1 ounce ({_g(LIMITS['total_grams'])} g) per order."
    items = order_totals(cart, subscribed=subscribed)["items"]
    if items > LIMITS["products_max"]:
        return f"It has ${items:,.2f} of products, and Val takes up to ${LIMITS['products_max']:,} of products per order."
    return None


def limit_fix(cart: list[Line]) -> str:
    """One short offer to get the order under the limit."""
    _, concentrate = _limit_grams(cart)
    if concentrate > LIMITS["concentrate_grams"]:
        return "Want me to swap a vape for some flower?"
    return "Want me to take something off?"


def member_profile(a: dict, past: list[dict]) -> dict:
    """What Val may know about a customer: their account, and the orders they've really placed here."""
    done = [{"id": o["id"], "placed": f"{datetime.fromtimestamp(o['placed_at'], AZ):%b %-d, %Y}", "status": o["status"], "total": o["total"],
             "lines": o["lines"], "items": [BY_ID[l["id"]]["name"] for l in o["lines"] if l["id"] in BY_ID]}
            for o in past if o["status"] != "canceled"][:10]
    return {"first_name": a["first"], "last_name": a["last"], "member_since": a["since"], "plan": a["plan"],
            "delivery_addresses": [{"label": x["label"], "line": x["line"]} for x in a["addresses"]],
            "the_usual": ({"meaning": "Their most recent order. Add these lines when they ask for the usual.",
                           "order_id": done[0]["id"], "lines": done[0]["lines"]} if done else None),
            "past_orders": done}
