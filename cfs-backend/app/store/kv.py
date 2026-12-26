"""Shared storage for orders, accounts, carts and calls: Upstash Redis when it's configured, else memory.

With KV_REST_API_URL / KV_REST_API_TOKEN (or UPSTASH_REDIS_REST_URL / _TOKEN) set, the Val on
Vercel (which the website and admin talk to) and the Val on this Mac (which answers texts and
places Val's calls) share the same data. Without them, data lives in this process only.
"""
import json
import logging
import os
import random
import threading
import time
import urllib.request
from contextlib import contextmanager
from typing import Any, Callable

from app.core import config  # noqa: F401  (loads .env files)

log = logging.getLogger("val.kv")

URL = (os.getenv("KV_REST_API_URL") or os.getenv("UPSTASH_REDIS_REST_URL") or "").rstrip("/")
TOKEN = os.getenv("KV_REST_API_TOKEN") or os.getenv("UPSTASH_REDIS_REST_TOKEN") or ""
SHARED = bool(URL and TOKEN)

_mem: dict[str, Any] = {}
_mem_lock = threading.RLock()


class Unavailable(OSError):
    """The shared store didn't answer. Nothing should be guessed from that: the API answers 503 (main.py)."""


def _redis(*cmd: Any) -> Any:
    req = urllib.request.Request(
        URL, data=json.dumps([str(c) for c in cmd]).encode(), method="POST",
        headers={"Authorization": f"Bearer {TOKEN}", "Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=8) as r:
            return json.loads(r.read()).get("result")
    except (OSError, ValueError) as e:
        raise Unavailable(f"shared store unreachable: {e}") from None


def get(key: str, default: Any = None) -> Any:
    if not SHARED:
        return json.loads(_mem[key]) if _alive(key) else default
    try:
        raw = _redis("GET", key)
        return json.loads(raw) if raw else default
    except Exception as e:
        log.warning("shared store unreachable: %s", e)
        return default


def put(key: str, value: Any, ttl_s: int | None = None) -> None:
    try:
        save(key, value, ttl_s)
    except Exception as e:
        log.warning("shared store unreachable: %s", e)


# get and put hide a store error, so they're only for things that can be lost (a text thread's history).
# Everything else below raises Unavailable: orders, accounts, carts, calls, who is an admin.

def fetch(key: str, default: Any = None) -> Any:
    if not SHARED:
        return get(key, default)
    raw = _redis("GET", key)
    return json.loads(raw) if raw else default


def fetch_all(keys: list[str]) -> list[Any]:
    """The values at `keys`, in order; None where there isn't one."""
    if not keys:
        return []
    if not SHARED:
        return [fetch(k) for k in keys]
    return [json.loads(raw) if raw else None for raw in _redis("MGET", *keys)]


def save(key: str, value: Any, ttl_s: int | None = None) -> None:
    raw = json.dumps(value)
    if not SHARED:
        _mem[key] = raw
        _mem_exp.pop(key, None)
        if ttl_s:
            _mem_exp[key] = time.time() + ttl_s
        return
    _redis("SET", key, raw, *(["EX", ttl_s] if ttl_s else []))


# --- small primitives for the hosted texting bridge (one reply per text, one writer per thread) ---

_mem_lists: dict[str, list[str]] = {}
_mem_exp: dict[str, float] = {}


def _alive(key: str) -> bool:
    exp = _mem_exp.get(key)
    if exp is not None and exp < time.time():
        _mem.pop(key, None)
        _mem_exp.pop(key, None)
        return False
    return key in _mem


def claim(key: str, ttl_s: int) -> bool:
    """Set `key` only if it doesn't exist yet (SET NX EX). True when this caller got it."""
    if not SHARED:
        with _mem_lock:
            if _alive(key):
                return False
            _mem[key] = "1"
            _mem_exp[key] = time.time() + ttl_s
            return True
    return _redis("SET", key, "1", "NX", "EX", ttl_s) == "OK"


# Saves only if the value is still the one that was read. No lock to expire or to be left behind.
_SWAP = """if (redis.call('GET', KEYS[1]) or '') ~= ARGV[1] then return 0 end
if ARGV[3] == '0' then redis.call('SET', KEYS[1], ARGV[2]) else redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3]) end
return 1"""


def change(key: str, edit: Callable[[Any], Any], ttl_s: int | None = None) -> Any:
    """Read `key`, let `edit` work out the new value, and save it, so that changes made at the same moment
    all count. `edit` gets None when there's nothing there, returns None to leave things as they are, and
    may run more than once. Returns what is stored afterwards."""
    if not SHARED:
        with _mem_lock:
            now = fetch(key)
            new = edit(json.loads(json.dumps(now)))
            if new is None:
                return now
            save(key, new, ttl_s)
            return new
    for _ in range(60):
        raw = _redis("GET", key) or ""
        new = edit(json.loads(raw) if raw else None)
        if new is None:
            return json.loads(raw) if raw else None
        if _redis("EVAL", _SWAP, 1, key, raw, json.dumps(new), ttl_s or 0) == 1:
            return new
        time.sleep(random.uniform(0.01, 0.08))
    raise Unavailable(f"{key} kept changing")


_CREATE = """local n = tonumber(ARGV[1])
for i = 1, n do if redis.call('EXISTS', KEYS[i]) == 1 then return 0 end end
for i = 1, n do redis.call('SET', KEYS[i], ARGV[i + 1]) end
for i = n + 1, #KEYS do redis.call('LPUSH', KEYS[i], ARGV[i + 1]) end
return 1"""


def create(values: dict[str, Any], lists: dict[str, str] | None = None) -> bool:
    """Save new records and put each one's id at the front of its lists, all of it or none. False when one of
    the keys is already taken."""
    lists = lists or {}
    if not SHARED:
        with _mem_lock:
            if any(_alive(k) for k in values):
                return False
            for k, v in values.items():
                save(k, v)
            for k, v in lists.items():
                _mem_lists.setdefault(k, []).insert(0, v)
            return True
    return _redis("EVAL", _CREATE, len(values) + len(lists), *values, *lists,
                  len(values), *(json.dumps(v) for v in values.values()), *lists.values()) == 1


def ids(key: str, limit: int) -> list[str]:
    """The newest `limit` ids on a list create() keeps, newest first."""
    if not SHARED:
        return _mem_lists.get(key, [])[:limit]
    return list(_redis("LRANGE", key, 0, limit - 1) or [])


def delete(key: str) -> None:
    if not SHARED:
        _mem.pop(key, None)
        _mem_exp.pop(key, None)
        _mem_lists.pop(key, None)
        return
    try:
        _redis("DEL", key)
    except Exception as e:
        log.warning("shared store unreachable: %s", e)


@contextmanager
def lock(key: str, wait_s: float = 10.0):
    """Hold `key` while doing something that touches more than one value (one value: use change()).
    Raises Unavailable if it can't be had in time, instead of going ahead without it."""
    end = time.time() + wait_s
    while not claim(f"{key}:lock", 15):
        if time.time() > end:
            raise Unavailable(f"{key} is busy")
        time.sleep(0.05)
    try:
        yield
    finally:
        delete(f"{key}:lock")


def push(key: str, value: Any, ttl_s: int) -> None:
    raw = json.dumps(value)
    if not SHARED:
        _mem_lists.setdefault(key, []).append(raw)
        return
    _redis("RPUSH", key, raw)
    _redis("EXPIRE", key, ttl_s)


def pop_all(key: str, limit: int = 50) -> list[Any]:
    """Take everything queued at `key`, oldest first."""
    if not SHARED:
        items, _mem_lists[key] = _mem_lists.get(key, [])[:limit], _mem_lists.get(key, [])[limit:]
        return [json.loads(x) for x in items]
    raw = _redis("LPOP", key, limit) or []
    return [json.loads(x) for x in (raw if isinstance(raw, list) else [raw])]


def length(key: str) -> int:
    if not SHARED:
        return len(_mem_lists.get(key, []))
    return int(_redis("LLEN", key) or 0)


def incr(key: str, ttl_s: int) -> int:
    """Count one more at `key`. Raises on a store error, so a limit never quietly stops counting."""
    if not SHARED:
        with _mem_lock:
            n = int(_mem[key]) + 1 if _alive(key) else 1
            _mem[key] = str(n)
            if n == 1:
                _mem_exp[key] = time.time() + ttl_s
            return n
    n = int(_redis("INCR", key))
    if n == 1:
        _redis("EXPIRE", key, ttl_s)
    return n
