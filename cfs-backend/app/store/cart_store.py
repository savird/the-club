"""Each member's cart, shared by the website and that member's text thread.

Carts are kept by id: a member's account id, or a guest's (guests.py, "g_..."). Every change bumps a
version and appends an event, so the site can show what changed and where it came from
("Added by text: ...").

They're in the shared store (kv.py), so the Val on Vercel (which the website talks to) and the Val on this Mac
(which answers texts) see the same carts. Every change also tells the pages showing that cart to look again.
"""
import time
from typing import Any, Callable

from app.store import kv, live
from app.agent import shop

MAX_EVENTS = 60
KEY = "club:cart:"
TTL_S = 60 * 60 * 24 * 14  # a cart nobody touches for two weeks is dropped
SHARED = kv.SHARED


def _load(cart: str) -> dict[str, Any]:
    return _or_new(kv.fetch(KEY + cart))


def _or_new(state: dict | None) -> dict[str, Any]:
    return state or {"v": 0, "lines": [], "events": []}


def _change(cart: str, edit: Callable[[dict | None], dict | None]) -> dict[str, Any]:
    before = [0]

    def noted(state: dict | None) -> dict | None:
        before[0] = _or_new(state)["v"]
        return edit(state)

    now = _or_new(kv.change(KEY + cart, noted, TTL_S))
    if now["v"] != before[0]:
        live.cart(cart)
    return now


def _event(state: dict, source: str, kind: str, **data: Any) -> None:
    state["v"] += 1
    state["events"].append({"v": state["v"], "at": time.time(), "source": source, "kind": kind, **data})
    del state["events"][:-MAX_EVENTS]


def lines(cart: str) -> list[dict]:
    return [dict(l) for l in _load(cart)["lines"]]


class Moved(Exception):
    """The cart changed since the version the website's change was made from. `cart` is how it stands now."""

    def __init__(self, cart: dict):
        super().__init__("The cart has changed.")
        self.cart = cart


def replace(cart: str, new_lines: list[dict], source: str, base: int | None = None) -> int:
    """The website sends its whole cart after a change it made itself. `base` is the version that change
    was made from; if someone else has changed the cart since, nothing is saved and Moved is raised."""
    clean = [{"id": l["id"], "qty": int(l["qty"])} for l in new_lines if l.get("id") in shop.BY_ID and int(l.get("qty", 0)) > 0]

    def edit(state: dict | None) -> dict | None:
        state = _or_new(state)
        if clean == state["lines"]:
            return None
        if base is not None and base != state["v"]:
            raise Moved({"v": state["v"], "lines": state["lines"]})
        state["lines"] = clean
        _event(state, source, "sync")
        return state

    return _change(cart, edit)["v"]


LINE_MAX = 50  # the most of one product a cart takes, as in the API


def join(cart: str, guest: str, new_lines: list[dict]) -> None:
    """A guest signed in: what's in their cart is added to what the account's cart already holds. Once per guest cart,
    so asking again after a lost answer adds nothing."""
    def edit(state: dict | None) -> dict | None:
        state = _or_new(state)
        done = state.setdefault("joined", [])
        if guest in done or not new_lines:
            return None
        done.append(guest)
        del done[:-MAX_EVENTS]
        for new in new_lines:
            line = next((l for l in state["lines"] if l["id"] == new["id"]), None)
            if line:
                line["qty"] = max(line["qty"], min(line["qty"] + new["qty"], LINE_MAX))
            else:
                state["lines"].append({"id": new["id"], "qty": new["qty"]})
        _event(state, "web", "sync")
        return state

    _change(cart, edit)


def apply(cart: str, op: str, pid: str, qty: int, source: str) -> None:
    """One change from Val (add / set / remove), mirrored from her tool calls."""
    def edit(state: dict | None) -> dict | None:
        state = _or_new(state)
        line = next((l for l in state["lines"] if l["id"] == pid), None)
        if op == "add":
            if line:
                line["qty"] += qty
            else:
                state["lines"].append({"id": pid, "qty": qty})
        elif op == "set" and line:
            line["qty"] = qty
        elif op == "remove" and line:
            state["lines"].remove(line)
        else:
            return None
        _event(state, source, op, id=pid, qty=qty)
        return state

    _change(cart, edit)


def order_placed(cart: str, order: dict, source: str) -> None:
    """Val or the team placed the whole cart as an order: the cart empties."""
    def edit(state: dict | None) -> dict:
        state = _or_new(state)
        state["lines"] = []
        _bought(state, order.get("id"))
        _event(state, source, "order", order=order)
        return state

    _change(cart, edit)


def _bought(state: dict, oid: str | None) -> bool:
    """Notes that this order's items have left the cart. False when they already had."""
    done = state.setdefault("bought", [])
    if not oid or oid in done:
        return False
    done.append(oid)
    del done[:-MAX_EVENTS]
    return True


def order_done(cart: str | None, oid: str, lines: list[dict], source: str = "system") -> bool:
    """Take a paid or delivered order's items out of its member's cart, once per order. Only the bought
    quantities go; anything added since stays. False when there was nothing to do (already taken out, or
    an order with no member)."""
    if not cart:
        return False
    bought: dict[str, int] = {}
    for l in lines:
        bought[l["id"]] = bought.get(l["id"], 0) + int(l["qty"])
    did = [False]

    def edit(state: dict | None) -> dict | None:
        state = _or_new(state)
        did[0] = _bought(state, oid)
        if not did[0]:
            return None
        left = [{"id": l["id"], "qty": l["qty"] - bought.get(l["id"], 0)} for l in state["lines"]]
        left = [l for l in left if l["qty"] > 0]
        if left != state["lines"]:
            state["lines"] = left
            _event(state, source, "sync")
        return state

    _change(cart, edit)
    return did[0]


def since(cart: str, v: int) -> dict:
    state = _load(cart)
    return {"v": state["v"], "lines": [dict(l) for l in state["lines"]], "events": [e for e in state["events"] if e["v"] > v]}



def many(carts: list[str]) -> dict[str, dict]:
    """Several carts at once, as since(cart, 0) gives them."""
    found = kv.fetch_all([KEY + c for c in carts])
    return {c: {k: _or_new(s)[k] for k in ("v", "lines", "events")} for c, s in zip(carts, found)}
