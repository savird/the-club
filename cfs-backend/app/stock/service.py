"""Keeps the stock table: checks the source on a schedule, and answers from the last check.

What's kept in the shared store:
  club:stock:menu     the last complete check: {"at", "source", "items": {key: Item + "at"}}
  club:stock:state    how the last try went: {"tried", "ok", "error", "blocked"}
  club:stock:matches  {our id: {"key", "ref", "by", "at"}}; key None: a person said the store doesn't have it
  club:stock:manual   {our id: {"status", "by", "at"}}: the team's own switch, which wins while it lasts
"""
import logging
import time
from datetime import datetime, timezone
from typing import Any

from app.core import config
from app.stock import matching, sources
from app.store import kv

log = logging.getLogger("val.stock")

MENU, STATE, MATCHES, MANUAL = (f"club:stock:{k}" for k in ("menu", "state", "matches", "manual"))
STALE_S = 45 * 60  # checked every 30 minutes (vercel.json); older than this is unknown
GRACE_S = 2 * 60 * 60  # after a failed check the last good one still counts this long, but an order needs a fresh answer
GAP_S = 10 * 60  # never check the whole menu more often: the menu itself is only renewed every 10 minutes
RECHECK_S = 5 * 60  # at checkout, a count older than this is asked for again
MANUAL_IN_S = 24 * 60 * 60  # "in stock" set by hand lasts a day; "out of stock" lasts until it's cleared
RETRY_S = (15, 45)  # a scheduled check that fails tries again after each of these, unless we were refused
RETRY_WITHIN_S = 150  # but doesn't start another try this long after the first: the schedule allows 5 minutes
CACHE_S = 10  # one answer from the shared store serves this long

IN, OUT, UNKNOWN = "in_stock", "out_of_stock", "unknown"

_cache: tuple[float, dict[str, Any]] | None = None
_catalog = [p for p in config.load("catalog.json") if not p.get("retired")]


def _tables() -> dict[str, Any]:
    global _cache
    if kv.SHARED and _cache and time.time() - _cache[0] < CACHE_S:
        return _cache[1]
    menu, state, matches, manual = kv.fetch_all([MENU, STATE, MATCHES, MANUAL])
    t = {"menu": menu or {}, "state": state or {}, "matches": matches or {}, "manual": manual or {}}
    _cache = (time.time(), t)
    return t


def _forget() -> None:
    global _cache
    _cache = None


def _iso(at: float | None) -> str | None:
    return datetime.fromtimestamp(at, timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z") if at else None


def _answer(status: str, at: float | None, why: str, left: int | None = None) -> dict[str, Any]:
    return {"status": status, "checkedAt": _iso(at), "why": why, "left": left}


def _good_for(state: dict[str, Any]) -> int:
    """How old the last complete check may be, in seconds. 0: not to be used at all, because the store refused us,
    or an owner has just allowed checks again and none has been tried yet."""
    if state.get("blocked"):
        return 0
    return STALE_S if state.get("ok") else GRACE_S if state.get("tried") else 0


def _look(pid: str, t: dict[str, Any], now: float) -> dict[str, Any]:
    hand = t["manual"].get(pid)
    if hand and (hand["status"] == OUT or now - hand["at"] < MANUAL_IN_S):
        return _answer(hand["status"], hand["at"], "manual")
    name = sources.setting()
    if name == "catalog":  # development and tests
        from app.agent import shop  # it asks this module about stock

        p = shop.BY_ID.get(pid)
        return _answer(IN if p and p["in_stock"] else OUT, now, "catalog", p.get("left") if p else None)  # a test may set how many are left
    if name == "off":
        return _answer(UNKNOWN, None, "off")
    menu, state = t["menu"], t["state"]
    at = menu.get("at") if menu.get("source") == name else None
    if state.get("blocked"):
        return _answer(UNKNOWN, at, "blocked")
    if at is None:
        return _answer(UNKNOWN, None, "never_checked")
    good_for = _good_for(state)
    if not good_for:
        return _answer(UNKNOWN, at, "failed")
    m = t["matches"].get(pid)
    if not m or not m.get("key"):
        return _answer(UNKNOWN, at, "no_match")
    if m["key"] in menu.get("unsure", {}):
        return _answer(UNKNOWN, at, "failed")  # the recheck at checkout didn't get an answer
    item = menu["items"].get(m["key"])
    at = max(at, (item or {}).get("at", 0))
    if now - at > good_for:
        return _answer(UNKNOWN, at, "stale" if state.get("ok") else "failed")
    if item and item["qty"] is None:
        return _answer(UNKNOWN, at, "no_count")
    left = item["qty"] if item else 0  # matched before and gone from a complete menu: they've stopped selling it
    return _answer(IN if left > 0 else OUT, at, "live", left)


def get_many(pids: list[str]) -> dict[str, dict[str, Any]]:
    now = time.time()
    try:
        t = _tables()
    except kv.Unavailable as e:
        log.warning("stock is unknown: %s", e)
        return {pid: _answer(UNKNOWN, None, "failed") for pid in pids}
    return {pid: _look(pid, t, now) for pid in pids}


def get_stock(pid: str) -> dict[str, Any]:
    return get_many([pid])[pid]


def get(pid: str) -> dict[str, Any]:
    """getStock: only what anyone may see, so not why, or how many are left."""
    s = get_stock(pid)
    return {"status": s["status"], "checkedAt": s["checkedAt"]}


def is_in(pid: str) -> bool:
    return get_stock(pid)["status"] == IN


def problem(pid: str, name: str, qty: int = 1) -> str | None:
    """Why this many can't be added or ordered, as a sentence for a shopper, or None. To them, stock we can't
    confirm is out of stock; only the team sees the difference."""
    s = get_stock(pid)
    if s["status"] != IN:
        return f"{name} is out of stock."
    if s["left"] is not None and qty > s["left"]:
        return f"Only {s['left']} of {name} left."
    return None


# ------------------------------------------------------------ checking

def _failed(e: sources.Failed) -> dict[str, Any]:
    blocked = isinstance(e, sources.Blocked)
    log.error("stock check %s: %s", "blocked, so checks have stopped" if blocked else "failed", e)
    told = bool((kv.fetch(STATE) or {}).get("told"))
    state = {"tried": time.time(), "ok": False, "error": str(e), "blocked": blocked, "told": True}
    kv.save(STATE, state)
    _forget()
    if not told:  # once when it starts, not every half hour
        left = 0 if blocked else GRACE_S - (time.time() - (kv.fetch(MENU) or {}).get("at", 0))
        _tell_owners(f"Val couldn't check stock: {e} "
                     + (f"For the next {max(1, round(left / 60))} minutes shoppers still see the last count, and an order only goes through if a fresh check of its items works. After that, everything not set by hand shows as out of stock. "
                        if left > 0 else "Shoppers see everything as out of stock, except what's set by hand. ")
                     + ("Checks have stopped until an owner allows them again on the Stock page." if blocked else "It tries again every 30 minutes, or use Check now on the Stock page."))
    return {k: v for k, v in state.items() if k != "told"}


def _tell_owners(message: str) -> None:
    from app.channels import support  # it asks this module about stock
    from app.store import admins

    try:
        for a in admins.all_admins():
            if a["role"] == admins.OWNER:
                support.text(a, message)
    except Exception as ex:  # telling them must never break a check
        log.warning("couldn't tell the owners about stock: %s", ex)


def _read(source: Any) -> dict[str, sources.Item]:
    """The whole menu, trying again after a plain failure. Never after a refusal."""
    began = time.monotonic()
    for wait in (*RETRY_S, None):
        try:
            return source.everything()
        except sources.Failed as e:
            if wait is None or not e.again or time.monotonic() - began > RETRY_WITHIN_S:
                raise
            log.warning("stock check failed, trying again in %s s: %s", wait, e)
            time.sleep(wait)
    raise AssertionError("unreachable")


def refresh() -> dict[str, Any]:
    """Check the whole menu, unless it was tried a moment ago. Never raises Failed: what happened is in the answer."""
    source = sources.current()
    if not source:
        return {"ran": False, "note": "No live stock source is on."}
    state = kv.fetch(STATE) or {}
    if state.get("blocked"):
        return {"ran": False, "note": f"Checks are stopped. {state['error']}"}
    if not kv.claim("club:stock:gap", GAP_S):
        return {"ran": False, "note": "Checked in the last 10 minutes."}
    try:
        items = _read(source)
    except sources.Failed as e:
        return {"ran": True, **_failed(e)}
    now = time.time()
    _match(items, now)
    kv.save(MENU, {"at": now, "source": source.name, "items": items})
    kv.save(STATE, {"tried": now, "ok": True, "error": "", "blocked": False})
    _forget()
    if state.get("told"):
        _tell_owners("Val can check stock again. The shop is showing live stock.")
    return {"ran": True, "ok": True, "items": len(items)}


def _match(items: dict[str, sources.Item], now: float) -> None:
    """Match what fits exactly. A person's choice is never changed, and a match outlives a sold-out item."""
    found = matching.exact(_catalog, items)

    def edit(old: dict | None) -> dict:
        new = dict(old or {})
        by_hand = {m["key"] for m in new.values() if m["by"] != "auto" and m["key"]}
        for pid, k in found.items():
            if new.get(pid, {}).get("by", "auto") == "auto" and k not in by_hand and new.get(pid, {}).get("key") != k:
                new[pid] = {"key": k, "ref": items[k]["ref"], "by": "auto", "at": now}
        return new

    kv.change(MATCHES, edit)


def recheck(pids: list[str]) -> None:
    """Checkout: ask again about these products if the last count isn't fresh. If that fails, they're unknown."""
    source = sources.current()
    if not source:
        return
    t, now = _tables(), time.time()
    if not _good_for(t["state"]) or t["menu"].get("source") != source.name:
        return  # already unknown
    want = {}
    for pid in pids:
        m = t["matches"].get(pid)
        if m and m.get("key"):
            at = max(t["menu"]["at"], (t["menu"]["items"].get(m["key"]) or {}).get("at", 0))
            if now - at > RECHECK_S:
                want[m["key"]] = m["ref"]
    if not want:
        return
    try:
        got = source.some(list(want.values()))
    except sources.Blocked as e:
        _failed(e)
        return
    except sources.Failed as e:
        log.warning("stock recheck failed: %s", e)
        got = None

    def edit(menu: dict | None) -> dict | None:
        if not menu or menu["source"] != source.name:
            return None
        for k in want:
            if got is None:
                menu.setdefault("unsure", {})[k] = now
            else:
                menu["items"][k] = {**(got.get(k) or {**(menu["items"].get(k) or {}), "ref": want[k], "qty": 0}), "at": now}
                menu.get("unsure", {}).pop(k, None)
        return menu

    kv.change(MENU, edit)
    _forget()


# ------------------------------------------------------------ the team's side

def set_manual(pid: str, status: str | None, by: str) -> None:
    set_many([pid], status, by)


def set_many(pids: list[str], status: str | None, by: str) -> None:
    """The switch for several products at once: all of them, or none if it can't be saved."""
    at = time.time()

    def edit(all_: dict | None) -> dict:
        all_ = {k: v for k, v in (all_ or {}).items() if k not in pids}
        return {**all_, **{pid: {"status": status, "by": by, "at": at} for pid in pids}} if status else all_

    kv.change(MANUAL, edit)
    _forget()


def set_match(pid: str, key: str | None, by: str) -> bool:
    """A person says which item this is (None: the store doesn't have it). False if there's no such item."""
    item = (kv.fetch(MENU) or {}).get("items", {}).get(key) if key else None
    if key and not item:
        return False
    kv.change(MATCHES, lambda old: {**(old or {}), pid: {"key": key, "ref": item["ref"] if item else None, "by": by, "at": time.time()}})
    _forget()
    return True


def resume() -> None:
    """Someone has looked into why the store refused us, and says to try again."""
    kv.save(STATE, {"tried": None, "ok": False, "error": "Waiting for the next check.", "blocked": False, "told": True})
    kv.delete("club:stock:gap")
    _forget()


def _until(hand: dict | None) -> dict | None:
    """With when it ends, so the team sees it coming. It's still listed after that, as something to look at again."""
    return hand and {**hand, "until": hand["at"] + MANUAL_IN_S if hand["status"] == IN else None}


def table() -> dict[str, Any]:
    """Everything /admin/stock shows."""
    t, now = _tables(), time.time()
    items = t["menu"].get("items", {})
    source = sources.current()
    rows = []
    for p in _catalog:
        m = t["matches"].get(p["id"])
        k = (m or {}).get("key")
        rows.append({
            "id": p["id"], "brand": p["brand"], "name": p["name"], "format": p["format"], "category": p["category"],
            "stock": _look(p["id"], t, now), "manual": _until(t["manual"].get(p["id"])),
            "match": {"key": k, "by": m["by"], "item": items.get(k)} if m else None,
            "candidates": [{"key": c, **items[c]} for c in matching.closest(p, items)] if items and not m else [],
        })
    return {"source": {"name": sources.setting(), "label": source.label if source else None}, "state": t["state"],
            "checkedAt": _iso(t["menu"].get("at")), "rows": rows}
