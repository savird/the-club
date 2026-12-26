"""Shared storage for carts and the call log: Upstash Redis when it's configured, else memory.

With KV_REST_API_URL / KV_REST_API_TOKEN (or UPSTASH_REDIS_REST_URL / _TOKEN) set, the Val on
Vercel (which the website and admin talk to) and the Val on this Mac (which answers texts and
places Val's calls) share the same data. Without them, data lives in this process only.
"""
import json
import logging
import os
import threading
import time
import urllib.request
from contextlib import contextmanager
from typing import Any

from app.core import config  # noqa: F401  (loads .env files)

log = logging.getLogger("val.kv")

URL = (os.getenv("KV_REST_API_URL") or os.getenv("UPSTASH_REDIS_REST_URL") or "").rstrip("/")
TOKEN = os.getenv("KV_REST_API_TOKEN") or os.getenv("UPSTASH_REDIS_REST_TOKEN") or ""
SHARED = bool(URL and TOKEN)

_mem: dict[str, Any] = {}
_mem_lock = threading.RLock()


def _redis(*cmd: Any) -> Any:
    req = urllib.request.Request(
        URL, data=json.dumps([str(c) for c in cmd]).encode(), method="POST",
        headers={"Authorization": f"Bearer {TOKEN}", "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=8) as r:
        return json.loads(r.read()).get("result")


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


# The same two, but a store error is raised. For data where a missed read or write can't pass quietly
# (who is an admin, whether ordering is open).

def fetch(key: str, default: Any = None) -> Any:
    if not SHARED:
        return get(key, default)
    raw = _redis("GET", key)
    return json.loads(raw) if raw else default


def save(key: str, value: Any, ttl_s: int | None = None) -> None:
    raw = json.dumps(value)
    if not SHARED:
        import time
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
        if _alive(key):
            return False
        _mem[key] = "1"
        _mem_exp[key] = time.time() + ttl_s
        return True
    try:
        return _redis("SET", key, "1", "NX", "EX", ttl_s) == "OK"
    except Exception as e:
        log.warning("shared store unreachable: %s", e)
        return True  # better a rare double reply than a lost text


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
def lock(key: str, wait_s: float = 3.0):
    """Hold `key` while reading, changing and writing it back, so two changes made at the same moment
    both count (across instances when the store is shared; in one process a thread lock is enough).
    A holder that died is waited out, never waited for forever."""
    if not SHARED:
        with _mem_lock:
            yield
        return
    end = time.time() + wait_s
    while not (got := claim(f"{key}:lock", 5)) and time.time() < end:
        time.sleep(0.05)
    try:
        yield
    finally:
        if got:
            delete(f"{key}:lock")


def push(key: str, value: Any, ttl_s: int) -> None:
    raw = json.dumps(value)
    if not SHARED:
        _mem_lists.setdefault(key, []).append(raw)
        return
    try:
        _redis("RPUSH", key, raw)
        _redis("EXPIRE", key, ttl_s)
    except Exception as e:
        log.warning("shared store unreachable: %s", e)


def pop_all(key: str, limit: int = 50) -> list[Any]:
    """Take everything queued at `key`, oldest first."""
    if not SHARED:
        items, _mem_lists[key] = _mem_lists.get(key, [])[:limit], _mem_lists.get(key, [])[limit:]
        return [json.loads(x) for x in items]
    try:
        raw = _redis("LPOP", key, limit) or []
        return [json.loads(x) for x in (raw if isinstance(raw, list) else [raw])]
    except Exception as e:
        log.warning("shared store unreachable: %s", e)
        return []


def length(key: str) -> int:
    if not SHARED:
        return len(_mem_lists.get(key, []))
    try:
        return int(_redis("LLEN", key) or 0)
    except Exception:
        return 0


def incr(key: str, ttl_s: int) -> int:
    if not SHARED:
        n = int(_mem.get(key, "0")) + 1
        _mem[key] = str(n)
        return n
    try:
        n = int(_redis("INCR", key))
        if n == 1:
            _redis("EXPIRE", key, ttl_s)
        return n
    except Exception:
        return 0
