"""Tool definitions, input validation and execution for the concierge."""
import json
from typing import Any, Callable

from pydantic import BaseModel, Field, ValidationError

from app import stock
from app.core import config
from app.channels import rep_call
from app.agent import shop
from app.store import accounts, cart_codes, guests, orders

SLOTS: dict[str, list[str]] = config.load("settings.json")["delivery_slots"]
CATEGORIES = ["Flower", "Pre-rolls", "Vapes", "Edibles", "Concentrates", "Topicals", "Accessories"]
MOST_HITS = 24  # the menu runs to hundreds; the model reads the best matches and can narrow the search
Emit = Callable[[dict], None]

_TOOLS = [
    {
        "name": "search_catalog",
        "description": "Search Val's catalog. Returns matching products with brand, strain type, format, potency, listed effects, retail price and Val Price (member_price), stock and any bundle offer. House brands come first. Call this before recommending anything; recommend only products it returns.",
        "input_schema": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "Free text, e.g. 'gummies', 'live rosin', 'Jukebox'"},
                "category": {"type": "string", "enum": CATEGORIES},
                "effects": {"type": "array", "items": {"type": "string"}, "description": "Listed effects, e.g. relaxed, social, uplifted, calm, sleepy, focused"},
                "strain_type": {"type": "string", "enum": ["Indica", "Sativa", "Hybrid", "CBD"]},
                "brand": {"type": "string", "description": "e.g. 'Copperstate Farms'"},
                "format": {"type": "string", "description": "e.g. '3.5 g', 'cartridge'"},
                "max_price": {"type": "number", "description": "Maximum Val Price in dollars"},
                "in_stock_only": {"type": "boolean"},
            },
        },
    },
    {
        "name": "get_product",
        "description": "Get one product by id, with all catalog fields.",
        "input_schema": {"type": "object", "properties": {"id": {"type": "string"}}, "required": ["id"]},
    },
    {
        "name": "show_products",
        "description": "Show product cards in the chat. Use whenever you recommend or point to products: one to three cards, each with a one-line reason in plain words. Cards already show name, brand, potency, format and prices.",
        "input_schema": {
            "type": "object",
            "properties": {
                "picks": {
                    "type": "array", "minItems": 1, "maxItems": 3,
                    "items": {
                        "type": "object",
                        "properties": {"id": {"type": "string"}, "reason": {"type": "string", "description": "One short sentence: why this fits"}},
                        "required": ["id", "reason"],
                    },
                },
                "spoken": {
                    "type": "string",
                    "description": "Only when the member's message was spoken ([spoken]): your spoken answer about these picks, two to four sentences, exactly as you'd say them aloud. It's read aloud as the cards appear, so don't also write it as text. Leave out otherwise.",
                },
            },
            "required": ["picks"],
        },
    },
    {
        "name": "add_to_cart",
        "description": "Add products to the member's cart. Call as soon as the member asks to add or buy something; no need to confirm. The page animates each item into the cart. Returns the updated cart with totals.",
        "input_schema": {
            "type": "object",
            "properties": {
                "items": {
                    "type": "array", "minItems": 1,
                    "items": {
                        "type": "object",
                        "properties": {"id": {"type": "string"}, "qty": {"type": "integer", "minimum": 1, "maximum": 10}},
                        "required": ["id", "qty"],
                    },
                }
            },
            "required": ["items"],
        },
    },
    {
        "name": "remove_from_cart",
        "description": "Remove a product from the cart entirely.",
        "input_schema": {"type": "object", "properties": {"id": {"type": "string"}}, "required": ["id"]},
    },
    {
        "name": "update_quantity",
        "description": "Set the quantity of a product already in the cart.",
        "input_schema": {
            "type": "object",
            "properties": {"id": {"type": "string"}, "qty": {"type": "integer", "minimum": 1, "maximum": 10}},
            "required": ["id", "qty"],
        },
    },
    {
        "name": "view_cart",
        "description": "Return the cart with every price and total computed by the shop. Use these numbers; never do the math yourself.",
        "input_schema": {"type": "object", "properties": {}},
    },
    {
        "name": "subscribe_and_save",
        "description": "Website and voice only, not text messages. Switch Subscribe & Save on or off for the whole cart: everything in it repeats on one schedule, at a discount today and on every delivery. Call it only when the shopper has said yes (or asks to stop). It shows in their cart and at checkout, and starts when the order is placed. Returns what it saves on this cart.",
        "input_schema": {
            "type": "object",
            "properties": {
                "on": {"type": "boolean"},
                "weeks": {"type": "integer", "enum": shop.SETTINGS["subscribe"]["weeks"], "description": "Weeks between deliveries. Leave out for every 4 weeks."},
            },
            "required": ["on"],
        },
    },
    {
        "name": "get_member_profile",
        "description": "Return the member's name, plan, saved delivery addresses, past orders (with product ids) and the_usual (their most recent order, ready to add; null when they haven't ordered yet).",
        "input_schema": {"type": "object", "properties": {}},
    },
    {
        "name": "get_bundles",
        "description": "Return the Box offer (any 3 items in one order, an extra percentage off; mix and match) and how many more items the current cart needs.",
        "input_schema": {"type": "object", "properties": {}},
    },
    {
        "name": "go_to_checkout",
        "description": "Only members can have you place an order (place_order); for a guest you can only take them to checkout, where they join first. Take the member to checkout: the page opens the cart and clicks Proceed to checkout, then you fill in checkout in front of them with your own cursor. Call when they say to buy now, check out, place the order, pay now or 'buy it'. Add the items first. Pass the delivery day, window and address when they name them ('noon' means the window it falls in). Set place_order true only when they clearly ask to pay or place the order now; then you press Place order for them. Fails if the cart is empty, over a purchase limit, or the window doesn't exist.",
        "input_schema": {
            "type": "object",
            "properties": {
                "delivery_day": {"type": "string", "enum": list(SLOTS)},
                "delivery_window": {"type": "string", "enum": sorted({s for v in SLOTS.values() for s in v})},
                "address": {"type": "string", "description": "The label of one of their saved addresses (get_member_profile). Leave out for their usual one."},
                "promo_code": {"type": "string", "description": "Text messages only: the promo code exactly as the member typed it. Never suggest, guess or make one up."},
                "place_order": {"type": "boolean"},
            },
        },
    },
    {
        "name": "call_representative",
        "description": "Get the shopper on the phone with a person from the Val team. Call it when they ask for a person, a human, a representative, customer service or a call back, or are upset in a way you can't fix. It calls the shopper's own phone; when they pick up, someone from the team is rung for them. A member is called on the number on file. A guest has none on file: ask for their number first and pass it as phone. It returns as soon as the call starts, before anyone has picked up, so nobody is connected yet.",
        "input_schema": {
            "type": "object",
            "properties": {
                "phone": {"type": "string", "description": "Guests only: the 10-digit US number they gave you to be called on"},
                "later": {"type": "boolean", "description": "true when they'd rather be called back than have their phone ring now. No call is placed; their number goes to whoever is on support"},
            },
        },
    },
    {
        "name": "check_call",
        "description": "How a call from call_representative is going right now: ringing, connected, missed and so on. Call it before saying anything about whether they were connected or whether anyone picked up.",
        "input_schema": {"type": "object", "properties": {"call_id": {"type": "string", "description": "The call_id call_representative returned"}}, "required": ["call_id"]},
    },
    {
        "name": "suggest_replies",
        "description": "Set the quick-reply chips above the member's input box. Call at the end of every reply with two to four short things the member might say next, in their own voice.",
        "input_schema": {
            "type": "object",
            "properties": {"replies": {"type": "array", "minItems": 2, "maxItems": 4, "items": {"type": "string", "maxLength": 40}}},
            "required": ["replies"],
        },
    },
]

# Stream tool inputs as they are generated; we validate them below because the API then doesn't.
TOOLS = [{**t, "eager_input_streaming": True} for t in _TOOLS]


class _Pick(BaseModel):
    id: str = Field(min_length=1)
    reason: str = Field(min_length=1)


class _Item(BaseModel):
    id: str = Field(min_length=1)
    qty: int = Field(ge=1, le=10)


class _Search(BaseModel):
    query: str | None = None
    category: str | None = None
    effects: list[str] | None = None
    strain_type: str | None = None
    brand: str | None = None
    format: str | None = None
    max_price: float | None = None
    in_stock_only: bool | None = None


class _Id(BaseModel):
    id: str = Field(min_length=1)


class _Show(BaseModel):
    picks: list[_Pick] = Field(min_length=1)
    spoken: str | None = Field(default=None, max_length=1200)


class _Add(BaseModel):
    items: list[_Item] = Field(min_length=1)


class _Checkout(BaseModel):
    delivery_day: str | None = None
    delivery_window: str | None = None
    address: str | None = None
    promo_code: str | None = Field(default=None, max_length=40)
    place_order: bool = False


class _Replies(BaseModel):
    replies: list[str] = Field(min_length=1)


class _Call(BaseModel):
    phone: str = Field(default="", max_length=40)
    later: bool = False


class _CallId(BaseModel):
    call_id: str = Field(min_length=1, max_length=40)


class _Subscribe(BaseModel):
    on: bool
    weeks: int | None = None


class _Empty(BaseModel):
    pass


SCHEMAS: dict[str, type[BaseModel]] = {
    "search_catalog": _Search,
    "get_product": _Id,
    "show_products": _Show,
    "add_to_cart": _Add,
    "remove_from_cart": _Id,
    "update_quantity": _Item,
    "view_cart": _Empty,
    "subscribe_and_save": _Subscribe,
    "get_member_profile": _Empty,
    "get_bundles": _Empty,
    "go_to_checkout": _Checkout,
    "call_representative": _Call,
    "check_call": _CallId,
    "suggest_replies": _Replies,
}


class Outcome(BaseModel):
    content: str
    is_error: bool = False


def _json(v: Any) -> Outcome:
    return Outcome(content=json.dumps(v))


def _offer(cart: list[shop.Line]) -> dict[str, Any]:
    """What Subscribe & Save would do for this cart."""
    t = shop.order_totals(cart, subscribed=True)
    return {"pct": shop.SETTINGS["subscribe"]["pct"], "saves_today": t["subscribe"], "items_total_with_it": t["items"]}


def _missing(pid: str) -> Outcome:
    return Outcome(content=f"No product with id {pid}. Use search_catalog to find real ids.", is_error=True)


def run_tool(name: str, raw: Any, cart: list[shop.Line], emit: Emit, member: bool = False, phone: bool = False, member_id: str | None = None,
             guest: str | None = None, visitor: str = "", origin: str = "") -> Outcome:
    """Runs one tool against this turn's cart. Mutates `cart`; sends UI events through `emit`.
    `member` is False for a guest: no profile, and no placing orders on their behalf.
    `phone` is True for a real text thread (sms_bridge): there is no page, so placing an order is instant.
    `guest` is the guest's cart id; `visitor` and `origin` are who is asking for a call, and the site's address."""
    schema = SCHEMAS.get(name)
    if schema is None:
        return Outcome(content=f"Unknown tool {name}", is_error=True)
    try:
        data = schema.model_validate(raw if isinstance(raw, dict) else {})
    except ValidationError as e:
        return Outcome(content=json.dumps({"INVALID_INPUT": [err["msg"] for err in e.errors()]}), is_error=True)
    a = data.model_dump()

    match name:
        case "search_catalog":
            hits = shop.search_catalog(**a)
            out = {"count": len(hits), "products": hits[:MOST_HITS]}
            if len(hits) > MOST_HITS:
                out["note"] = f"The first {MOST_HITS} of {len(hits)} matches. Narrow it with category, strain_type, effects, brand, format or max_price to see others."
            return _json(out)
        case "get_product":
            p = shop.BY_ID.get(a["id"])
            return _json(shop.product_view(p)) if p else _missing(a["id"])
        case "show_products":
            picks = a["picks"][:3]
            bad = next((pk for pk in picks if pk["id"] not in shop.BY_ID), None)
            if bad:
                return _missing(bad["id"])
            emit({"t": "products", "picks": picks})
            return Outcome(content=f"Showing {len(picks)} card(s) in the chat, each with an Add button.")
        case "add_to_cart":
            added, problems = [], []
            for it in a["items"]:
                p = shop.BY_ID.get(it["id"])
                if not p:
                    problems.append(f"No product with id {it['id']}.")
                    continue
                line = next((l for l in cart if l["id"] == it["id"]), None)
                had = line["qty"] if line else 0
                if why := stock.problem(p["id"], p["name"], had + it["qty"]):
                    problems.append(f"{why} {had} already in the cart." if had else f"{why} Offer the closest match instead.")
                    continue
                if line:
                    line["qty"] += it["qty"]
                else:
                    cart.append({"id": it["id"], "qty": it["qty"]})
                emit({"t": "cart", "op": "add", "id": it["id"], "qty": it["qty"]})
                added.append(f"{p['name']} × {it['qty']}")
            out = {"added": added, "problems": problems, "cart": shop.cart_view(cart)}
            if added and not phone:
                out["subscribe_and_save"] = _offer(cart)
            return Outcome(content=json.dumps(out),
                           is_error=not added)
        case "remove_from_cart":
            line = next((l for l in cart if l["id"] == a["id"]), None)
            if not line:
                return Outcome(content="That product is not in the cart.", is_error=True)
            cart.remove(line)
            emit({"t": "cart", "op": "remove", "id": a["id"]})
            return _json({"removed": a["id"], "cart": shop.cart_view(cart)})
        case "update_quantity":
            line = next((l for l in cart if l["id"] == a["id"]), None)
            if not line:
                return Outcome(content="That product is not in the cart; use add_to_cart.", is_error=True)
            if a["qty"] > line["qty"] and (why := stock.problem(a["id"], shop.BY_ID[a["id"]]["name"], a["qty"])):
                return Outcome(content=f"{why} The cart is unchanged.", is_error=True)
            line["qty"] = a["qty"]
            emit({"t": "cart", "op": "set", "id": a["id"], "qty": a["qty"]})
            return _json({"updated": a["id"], "qty": a["qty"], "cart": shop.cart_view(cart)})
        case "subscribe_and_save":
            if phone:
                return Outcome(content="That can't be done by text. They can switch on Subscribe & Save in the cart or at checkout on the website.", is_error=True)
            sub = shop.SETTINGS["subscribe"]
            if not a["on"]:
                emit({"t": "subscribe", "weeks": None})
                return _json({"subscribe_and_save": "off"})
            if not cart:
                return Outcome(content="The cart is empty. Add something first.", is_error=True)
            weeks = a["weeks"] or sub["default_weeks"]
            if weeks not in sub["weeks"]:
                return Outcome(content=f"Deliveries can be every {', '.join(map(str, sub['weeks']))} weeks. Ask which one.", is_error=True)
            emit({"t": "subscribe", "weeks": weeks})
            return _json({"subscribe_and_save": "on", "every_weeks": weeks, **_offer(cart),
                          "note": "It covers the whole cart and starts when they place this order." + ("" if member else " They join at checkout first; the savings are off Val Prices.")})
        case "view_cart":
            return _json(shop.cart_view(cart))
        case "get_member_profile":
            if not member:
                return Outcome(content="The shopper is a guest, not signed in. There is no profile; don't use a name or past orders.", is_error=True)
            me = accounts.get(member_id)
            return _json(shop.member_profile(me, orders.of(me["id"]))) if me else Outcome(content="Their profile couldn't be read.", is_error=True)
        case "get_bundles":
            return _json({"box": shop.box_offer(cart)})
        case "go_to_checkout":
            if not cart:
                return Outcome(content="The cart is empty. Add something first.", is_error=True)
            if problem := shop.limit_problem(cart):
                return Outcome(content=f"This can't be ordered as it is. {problem} Tell them, and ask what to take off.", is_error=True)
            day = a.get("delivery_day") or ("Today" if a.get("delivery_window") in SLOTS["Today"] else None)
            if not day and a.get("delivery_window"):
                day = next((d for d, ws in SLOTS.items() if a["delivery_window"] in ws), None)
            window = a.get("delivery_window")
            if (day and day not in SLOTS) or (window and (not day or window not in SLOTS[day])):
                options = "; ".join(f"{d}: {', '.join(ws)}" for d, ws in SLOTS.items())
                return Outcome(content=f"No {window or 'delivery'} window{(' on ' + day) if day else ''}. Windows are {options}. Ask which one they want.", is_error=True)
            wanted_pay = bool(a.get("place_order"))
            if phone:
                if not wanted_pay:
                    return Outcome(content=(
                        "Nothing placed. Over text there is no checkout page: once they confirm, call go_to_checkout "
                        "again with place_order true and the window and address."), is_error=True)
                if not window:
                    options = "; ".join(f"{d}: {', '.join(ws)}" for d, ws in SLOTS.items())
                    return Outcome(content=f"Not placed: no delivery window yet. Windows are {options}. Ask which one.", is_error=True)
                me = accounts.get(member_id)
                where = accounts.address(me, a["address"]) if me else None
                if not where:
                    saved = ", ".join(x["label"] for x in (me or {}).get("addresses", []))
                    return Outcome(content=(f"Not placed: they have no saved address called that. Saved: {saved}. Ask which one." if saved else
                                            "Not placed: there's no delivery address on their account. They can add one on the website, under their account, then text you again."), is_error=True)
                code = a.get("promo_code") or ""
                if not shop.SETTINGS["payments"]["bank_connected"] and not code.strip():
                    return Outcome(content="Not placed: bank payment isn't available yet, so an order needs a promo code. Ask if they have one. Don't suggest or hint at a code.", is_error=True)
                if code.strip() and not shop.promo(code):
                    return Outcome(content="Not placed: that promo code isn't valid. Tell them, and ask them to check it. Don't suggest a code.", is_error=True)
                if why := shop.code_problem(code):
                    return Outcome(content=f"Not placed: {why} Tell them.", is_error=True)
            plan = {"day": day, "window": window, "address": a.get("address"), "pay": wanted_pay and member}
            if phone:
                plan["promo"] = a.get("promo_code") or ""
            emit({"t": "checkout", **plan})
            if not member:
                note = (
                    "The shopper is a guest, so you can't pay or place the order for them. They're being taken to checkout, "
                    "where they join Val first (their mobile number, ID and plan), then choose delivery and place the order themselves. "
                    "Tell them that in one short line" + (" and that you can't place it for them until they're a member." if wanted_pay else ".")
                )
            elif plan["pay"] and phone:
                note = ("The order is placed right after your reply, and a text with the order number, total, window and address goes "
                        "out automatically. If it can't be placed, they're told why. Reply with one short, warm line (like "
                        "'Placing it now.') and no details, and don't say it's placed.")
            elif plan["pay"]:
                note = "You'll fill in checkout with your cursor and place the order."
            else:
                note = "The member is being taken to checkout to review it."
            return _json({"ok": True, "note": note, "plan": plan, "cart": shop.cart_view(cart)})
        case "call_representative":
            m = accounts.get(member_id) if member else None  # a member is only called on the number in their profile
            if not m and not rep_call.e164(a["phone"]):
                return Outcome(content="No call placed: the shopper is a guest with no number on file. Ask for the 10-digit US number to call them on, then call this again with it.", is_error=True)
            g = None if m else guests.get(guest)
            r = rep_call.place(phone=m.get("phone", "") if m else a["phone"], member=m["id"] if m else None,
                               guest=cart_codes.issue(g["id"])["code"] if g else None, via="nora", visitor=visitor, origin=origin, later=a["later"])
            if r["call"]:
                emit({"t": "call", "id": r["call"], "status": r["status"], "text": r["message"]})  # the page shows how it goes, live
            if not r["ok"]:
                return Outcome(content=f"No call was placed. {r['message']} Tell the shopper exactly that and offer to keep helping. Don't say anyone was reached.", is_error=True)
            if r["status"] == "requested":
                return Outcome(content=f"No call was placed now. {r['message']} Say exactly that in one short line.")
            return _json({"call_id": r["call"], "status": r["status"], "connected": r["status"] == "connected", "tell_them": r["message"],
                          "note": "Say in one short line that their phone is about to ring. They are not connected to anyone yet, so don't say they are."})
        case "check_call":
            s = rep_call.status(a["call_id"])
            if not s:
                return Outcome(content="No call with that id. Don't say anyone was reached.", is_error=True)
            return _json({"status": s["status"], "connected": s["status"] == "connected", "tell_them": s["message"]})
        case "suggest_replies":
            replies = [r.strip()[:40] for r in a["replies"] if r.strip()][:4]
            emit({"t": "chips", "items": replies})
            return Outcome(content="Chips updated.")
    return Outcome(content=f"Unhandled tool {name}", is_error=True)
