"""Each member's cart, shared by the website and that member's text thread.

There is one cart per demo member (members.json), keyed by member id. Every change bumps a
version and appends an event, so the site can show what changed and where it came from
("Added by text: ...").

Where carts live:
  - Upstash Redis when KV_REST_API_URL / KV_REST_API_TOKEN (or UPSTASH_REDIS_REST_URL / _TOKEN)
    are set. Then the Val on Vercel (which the website talks to) and the Val on this Mac (which
    answers texts) see the same carts.
  - Otherwise in memory, which only works when the website and the texting bridge are the same
    process (the local demo). Restarting clears it.
"""
import time
from typing import Any

from app.store import kv
from app.agent import shop

MAX_EVENTS = 60
KEY = "club:cart:"
TTL_S = 60 * 60 * 24 * 14  # a cart nobody touches for two weeks is dropped
SHARED = kv.SHARED


def _mid(mid: str | None) -> str:
    if mid and mid.startswith("g_"):  # a guest's cart (guests.py); never a member's
        return mid
    return shop.member(mid)["id"]


def _load(mid: str | None) -> dict[str, Any]:
    return kv.get(KEY + _mid(mid)) or {"v": 0, "lines": [], "events": []}


def _save(mid: str | None, state: dict[str, Any]) -> None:
    kv.put(KEY + _mid(mid), state, TTL_S)


def _held(mid: str | None):
    """Holds one cart while it's read, changed and written back, so a shopper and the team changing it at
    the same moment both count. Not re-entrant on the shared store: never nest it for the same cart."""
    return kv.lock(KEY + _mid(mid))


def _event(state: dict, source: str, kind: str, **data: Any) -> None:
    state["v"] += 1
    state["events"].append({"v": state["v"], "at": time.time(), "source": source, "kind": kind, **data})
    del state["events"][:-MAX_EVENTS]


def lines(mid: str | None) -> list[dict]:
    return [dict(l) for l in _load(mid)["lines"]]


class Moved(Exception):
    """The cart changed since the version the website's change was made from. `cart` is how it stands now."""

    def __init__(self, cart: dict):
        super().__init__("The cart has changed.")
        self.cart = cart


def replace(mid: str | None, new_lines: list[dict], source: str, base: int | None = None) -> int:
    """The website sends its whole cart after a change it made itself. `base` is the version that change
    was made from; if someone else has changed the cart since, nothing is saved and Moved is raised."""
    with _held(mid):
        state = _load(mid)
        clean = [{"id": l["id"], "qty": int(l["qty"])} for l in new_lines if l.get("id") in shop.BY_ID and int(l.get("qty", 0)) > 0]
        if clean == state["lines"]:
            return state["v"]
        if base is not None and base != state["v"]:
            raise Moved({"v": state["v"], "lines": [dict(l) for l in state["lines"]]})
        state["lines"] = clean
        _event(state, source, "sync")
        _save(mid, state)
        return state["v"]


def apply(mid: str | None, op: str, pid: str, qty: int, source: str) -> None:
    """One change from Val (add / set / remove), mirrored from her tool calls."""
    with _held(mid):
        state = _load(mid)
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
            return
        _event(state, source, op, id=pid, qty=qty)
        _save(mid, state)


def order_placed(mid: str | None, order: dict, source: str) -> None:
    """Val or the team placed the whole cart as an order: the cart empties."""
    with _held(mid):
        state = _load(mid)
        state["lines"] = []
        _bought(state, order.get("id"))
        _event(state, source, "order", order=order)
        _save(mid, state)


def _bought(state: dict, oid: str | None) -> bool:
    """Notes that this order's items have left the cart. False when they already had."""
    done = state.setdefault("bought", [])
    if not oid or oid in done:
        return False
    done.append(oid)
    del done[:-MAX_EVENTS]
    return True


def order_done(mid: str | None, oid: str, lines: list[dict], source: str = "system") -> bool:
    """Take a paid or delivered order's items out of its member's cart, once per order. Only the bought
    quantities go; anything added since stays. False when there was nothing to do (already taken out, or
    no such member)."""
    if mid not in shop.MEMBERS:
        return False
    with _held(mid):
        state = _load(mid)
        if not _bought(state, oid):
            return False
        bought: dict[str, int] = {}
        for l in lines:
            bought[l["id"]] = bought.get(l["id"], 0) + int(l["qty"])
        left = [{"id": l["id"], "qty": l["qty"] - bought.get(l["id"], 0)} for l in state["lines"]]
        left = [l for l in left if l["qty"] > 0]
        if left != state["lines"]:
            state["lines"] = left
            _event(state, source, "sync")
        _save(mid, state)
        return True


def since(mid: str | None, v: int) -> dict:
    state = _load(mid)
    return {"v": state["v"], "lines": [dict(l) for l in state["lines"]], "events": [e for e in state["events"] if e["v"] > v]}


def reset() -> None:
    """Empty every member's cart."""
    for mid in shop.MEMBERS:
        with _held(mid):
            state = _load(mid)
            state["lines"] = []
            _event(state, "system", "reset")
            _save(mid, state)
