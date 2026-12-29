"""The discounts and promo codes, set by an owner on the dashboard (/admin/discounts).

What's saved here is written over the numbers in app/agent/shop.py, so the site, checkout, texts, calls and Val all
use the same ones. Until an owner saves something, data/settings.json and data/promos.json apply.
"""
import logging
import re
import threading
import time
from typing import Any

from app.agent import shop
from app.store import kv

KEY = "club:discounts"
FRESH_S = 5  # how long a server goes on with what it last read
CODES_MAX = 100
log = logging.getLogger("val.discounts")

# as the files have them
MEMBER_PCT = 30
_FILE: dict[str, Any] = {"member": MEMBER_PCT, "box": shop.BOX["pct"], "subscribe": shop.SETTINGS["subscribe"]["pct"],
                         "codes": [{"code": c, "pct": p["pct"], "active": p["active"]} for c, p in shop.PROMOS.items() if isinstance(p, dict)]}
_lock = threading.Lock()
_now: dict[str, Any] = _FILE
_read_at = 0.0


def current() -> dict[str, Any]:
    """The discounts in use."""
    return _now


def _use(d: dict[str, Any]) -> None:
    global _now
    with _lock:
        if d == _now:
            return
        for p in shop.BY_ID.values():
            p["member_price"] = shop.pct_off(p["retail_price"], d["member"])
        shop.BOX["pct"] = d["box"]
        shop.SETTINGS["subscribe"]["pct"] = d["subscribe"]
        codes = {c["code"]: {"pct": c["pct"], "active": c["active"]} for c in d["codes"]}
        shop.PROMOS.update(codes)
        for gone in set(shop.PROMOS) - set(codes):
            shop.PROMOS.pop(gone, None)
        _now = d


def refresh() -> None:
    """Read them now. Raises when the store can't be reached: an order isn't priced on a guess."""
    global _read_at
    d = {**_FILE, **(kv.fetch(KEY) or {})}
    _use(d)
    _read_at = time.monotonic()


def keep_fresh() -> None:
    """Before each request. Carries on with the last ones if the store doesn't answer."""
    global _read_at
    if time.monotonic() - _read_at < FRESH_S:
        return
    try:
        refresh()
    except Exception as e:
        _read_at = time.monotonic()
        log.warning("couldn't read the discounts: %s", e)


def save(member: int, box: int, subscribe: int, codes: list[dict[str, Any]]) -> dict[str, Any]:
    for name, pct, least in (("member", member, 1), ("box", box, 0), ("Subscribe & Save", subscribe, 1)):
        if not least <= pct <= 90:
            raise ValueError(f"The {name} discount must be a whole number from {least} to 90.")
    if len(codes) > CODES_MAX:
        raise ValueError(f"No more than {CODES_MAX} codes.")
    out: list[dict[str, Any]] = []
    for c in codes:
        code = c["code"].strip().upper()
        if not re.fullmatch(r"[A-Z0-9]{3,20}", code):
            raise ValueError("A code is 3 to 20 letters and numbers, with no spaces.")
        if any(x["code"] == code for x in out):
            raise ValueError(f"{code} is in the list twice.")
        if not 1 <= c["pct"] <= 100:
            raise ValueError(f"{code} must take off a whole number from 1 to 100 percent.")
        out.append({"code": code, "pct": c["pct"], "active": bool(c["active"])})
    kv.save(KEY, {"member": member, "box": box, "subscribe": subscribe, "codes": out})
    refresh()
    return current()


def nobody_can_order() -> bool:
    """No bank is connected, and no code that's on makes an order free."""
    return not shop.SETTINGS["payments"]["bank_connected"] and not any(c["active"] and c["pct"] == 100 for c in _now["codes"])
