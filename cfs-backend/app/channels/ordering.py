"""Placing an order. The website, a text to Val and the team's checkout all come through place(), so the
price, the promo code, the limits and the order hours are the same however an order is placed.
"""
import asyncio
from typing import Any

from app import stock
from app.agent import shop
from app.channels import delivery
from app.store import cart_store, discounts, pilot

SLOTS: dict[str, list[str]] = shop.SETTINGS["delivery_slots"]


class Refused(Exception):
    """The order wasn't placed. The message is for the customer. `closed`: outside the hours or over the day's cap."""

    def __init__(self, message: str, closed: bool = False):
        super().__init__(message)
        self.closed = closed


def refusal(cart: list[shop.Line], code: str, subscribed: bool = False) -> str | None:
    """Why this cart can't be ordered, as a sentence for the customer, or None."""
    if not any(l["id"] in shop.BY_ID for l in cart):
        return "Your cart is empty."
    for l in cart:
        if l["id"] in shop.BY_ID and (why := stock.problem(l["id"], shop.BY_ID[l["id"]]["name"], l["qty"])):
            return why
    if code and not shop.promo(code):
        return "That promo code isn't valid."
    if why := shop.code_problem(code):
        return why
    if not code and not shop.SETTINGS["payments"]["bank_connected"]:
        return "Bank payment isn't available yet, so this order needs a promo code."
    return shop.limit_problem(cart, subscribed)


async def place(account: dict[str, Any], cart: list[shop.Line], *, source: str, day: str, slot: str, address: dict[str, Any],
                code: str = "", tip: float = 0, subscribed: bool = False, key: str = "", shown: float | None = None) -> dict[str, Any]:
    """Place an order for a customer and start its delivery. Raises Refused. `shown` is the total their page showed them."""
    await asyncio.to_thread(discounts.refresh)
    await asyncio.to_thread(stock.recheck, [l["id"] for l in cart])  # the store may have sold the last one since
    if why := refusal(cart, code, subscribed):
        raise Refused(why)
    if slot not in SLOTS.get(day, []):
        raise Refused("Pick a delivery window.")
    amounts = shop.order_totals(cart, subscribed=subscribed, tip=tip, code=code)
    if shown is not None and abs(shown - amounts["total"]) > 0.02:  # a cent or so is only rounding
        raise Refused("Our prices changed while this page was open. Refresh it in a minute to see the new total.")
    free = amounts["promo"]
    try:
        o = pilot.place({
            "member": account["id"], "customer": {"first": account["first"], "last": account["last"]}, "source": source, "day": day, "slot": slot,
            "address_label": address["label"], "address_line": address["line"], "address_at": address.get("location"),
            "lines": cart, "amounts": amounts, "promo": free, "total": amounts["total"], "tip": amounts["tip"],
            # a free order has nothing to pay, so no payment to wait for
            "payment": None if free else {"status": "awaiting", "channel": {"sms": "text", "admin": "team"}.get(source, "web")},
        }, key)
    except pilot.Closed as e:
        raise Refused(str(e), closed=True) from None
    if o.get("repeat"):
        return o
    if free:
        cart_store.order_done(o["member"], o["id"], o["lines"])
    return await delivery.dispatch(o)


def total_words(o: dict[str, Any]) -> str:
    """The order's total for a text, saying what it includes."""
    if o.get("promo"):
        return f"$0.00 with code {o['promo']}"
    return f"${o['total']:.2f} with the service fee and tax"
