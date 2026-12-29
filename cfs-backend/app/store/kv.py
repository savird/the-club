"""Shared storage for orders, accounts, carts and calls: Supabase Postgres when it's configured, else memory.

With POSTGRES_URL set, the Val on Vercel (which the website and admin talk to) and the Val on this Mac (which
answers texts and places Val's calls) share the same data. Without it, data lives in this process only, which
is refused on Vercel. The tables are in supabase/migrations/.
"""
import json
import logging
import os
import random
import threading
import time
from contextlib import contextmanager
from typing import Any, Callable, Iterator
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

import psycopg

from app.core import config  # noqa: F401  (loads .env files)

log = logging.getLogger("val.kv")


def _dsn(url: str) -> str:
    """The address as Postgres' own library takes it: hosts add settings it doesn't know (supa=, pgbouncer=)."""
    u = urlsplit(url.strip())
    known = {k: v for k, v in parse_qsl(u.query) if k in ("sslmode", "sslrootcert", "host", "port", "user", "dbname")}
    if u.hostname not in (None, "localhost", "127.0.0.1", "::1"):
        known.setdefault("sslmode", "require")
    return urlunsplit((u.scheme, u.netloc, u.path, urlencode(known), ""))


URL = _dsn(os.getenv("POSTGRES_URL") or "") if os.getenv("POSTGRES_URL") else ""
SHARED = bool(URL)
if os.getenv("VERCEL") and not SHARED:
    raise RuntimeError("POSTGRES_URL isn't set. On Vercel each copy has its own memory, so orders and carts would be lost.")

_mem: dict[str, Any] = {}
_mem_lock = threading.RLock()


class Unavailable(OSError):
    """The shared store didn't answer. Nothing should be guessed from that: the API answers 503 (main.py)."""


ANSWER_S = 8  # a statement that takes longer is given up on, by the database and here
IDLE_S = 20  # a connection unused for longer is replaced: Vercel pauses a copy between requests, and its connections die
MOST = 8  # connections one copy holds at once

_free: list[tuple[float, str, "_Connection"]] = []
_free_lock = threading.Lock()
_turn = threading.BoundedSemaphore(MOST)


class _Connection(psycopg.Connection):
    """Stops waiting for an answer after a while. The library itself would wait for ever."""

    def wait(self, gen, interval=0.1):
        def limited(end=time.monotonic() + ANSWER_S + 2):
            try:
                step = next(gen)
                while True:
                    ready = yield step
                    if not ready and time.monotonic() > end:
                        raise psycopg.OperationalError("no answer in time")
                    step = gen.send(ready)
            except StopIteration as e:
                return e.value

        return super().wait(limited(), interval)


@contextmanager
def _db() -> Iterator[psycopg.Cursor]:
    """A cursor on a connection of our own for a moment. Through Supabase's transaction pooler, the next statement
    can be on another database connection, so nothing is prepared or left set between them."""
    if not _turn.acquire(timeout=ANSWER_S):
        raise Unavailable("shared store busy")
    conn = None
    try:
        with _free_lock:
            while _free and conn is None:
                at, url, c = _free.pop()
                if url == URL and time.time() - at < IDLE_S and not c.closed:
                    conn = c
                else:
                    c.close()
        conn = conn or _Connection.connect(URL, autocommit=True, prepare_threshold=None, connect_timeout=5,
                                           cursor_factory=psycopg.ClientCursor, application_name="val")
        with conn.cursor() as cur:
            yield cur
        with _free_lock:
            _free.append((time.time(), URL, conn))
        conn = None
    except psycopg.Error as e:
        raise Unavailable(f"shared store unreachable: {type(e).__name__}: {e}") from None
    finally:
        if conn is not None:
            conn.close()
        _turn.release()


_LIMIT = f"set local statement_timeout = {ANSWER_S * 1000}; "  # sent with the statement, so it costs no extra trip


def _sql(q: str, *args: Any) -> list[tuple]:
    """Runs one statement, all or nothing, and returns its rows."""
    with _db() as cur:
        cur.execute(_LIMIT + q, args)
        cur.nextset()
        return cur.fetchall() if cur.description else []


_ALIVE = "(expires_at is null or expires_at > now())"
_UNTIL = "now() + %s * interval '1 second'"  # null seconds: null, so it's kept


def ready() -> None:
    """Raises if the database hasn't been set up. Never sets it up itself."""
    if SHARED and not _sql("select to_regclass('val.kv') is not null and to_regclass('val.kv_list') is not null")[0][0]:
        raise RuntimeError("The database has no val tables. Apply supabase/migrations/ to it first (docs/SUPABASE.md).")


def _tidy() -> None:
    """Now and then, clear away a few things that have expired. They already count as gone."""
    if random.random() > 0.02:
        return
    try:
        for table, id_ in (("kv", "key"), ("kv_list", "id")):
            _sql(f"delete from val.{table} where {id_} in (select {id_} from val.{table} where expires_at < now() limit 500 for update skip locked)")
    except Unavailable as e:
        log.warning("%s", e)


def get(key: str, default: Any = None) -> Any:
    if not SHARED:
        return json.loads(_mem[key]) if _alive(key) else default
    try:
        return fetch(key, default)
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
    raw = _read(key)
    return default if raw is None else json.loads(raw)


def _read(key: str) -> str | None:
    rows = _sql(f"select value from val.kv where key = %s and {_ALIVE}", key)
    return rows[0][0] if rows else None


def fetch_all(keys: list[str]) -> list[Any]:
    """The values at `keys`, in order; None where there isn't one."""
    if not keys:
        return []
    if not SHARED:
        return [fetch(k) for k in keys]
    found = dict(_sql(f"select key, value from val.kv where key = any(%s) and {_ALIVE}", list(keys)))
    return [json.loads(found[k]) if k in found else None for k in keys]


def save(key: str, value: Any, ttl_s: int | None = None) -> None:
    raw = json.dumps(value)
    if not SHARED:
        _mem[key] = raw
        _mem_exp.pop(key, None)
        if ttl_s:
            _mem_exp[key] = time.time() + ttl_s
        return
    _sql(f"insert into val.kv (key, value, expires_at) values (%s, %s, {_UNTIL}) "
         "on conflict (key) do update set value = excluded.value, expires_at = excluded.expires_at", key, raw, ttl_s or None)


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
    """Set `key` only if it doesn't exist yet. True when this caller got it."""
    if not SHARED:
        with _mem_lock:
            if _alive(key):
                return False
            _mem[key] = "1"
            _mem_exp[key] = time.time() + ttl_s
            return True
    got = _new(key, "1", ttl_s)
    _tidy()
    return got


# Only where there's nothing, or nothing that hasn't expired.
_NEW = f"""insert into val.kv as was (key, value, expires_at) values (%s, %s, {_UNTIL})
on conflict (key) do update set value = excluded.value, expires_at = excluded.expires_at where was.expires_at <= now() returning 1"""


def _new(key: str, raw: str, ttl_s: int | None) -> bool:
    return bool(_sql(_NEW, key, raw, ttl_s))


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
        raw = _read(key)
        new = edit(None if raw is None else json.loads(raw))
        if new is None:
            return None if raw is None else json.loads(raw)
        # saved only if the value is still the one that was read: no lock to expire or to be left behind
        if _new(key, json.dumps(new), ttl_s or None) if raw is None else _sql(
                f"update val.kv set value = %s, expires_at = {_UNTIL} where key = %s and value = %s and {_ALIVE} returning 1",
                json.dumps(new), ttl_s or None, key, raw):
            return new
        time.sleep(random.uniform(0.01, 0.08))
    raise Unavailable(f"{key} kept changing")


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
    with _db() as cur, cur.connection.transaction() as whole:
        cur.execute(_LIMIT)
        for k in sorted(values):  # in the same order everywhere, so two of these can't each wait for the other
            cur.execute(_NEW, (k, json.dumps(values[k]), None))
            if not cur.fetchone():
                raise psycopg.Rollback(whole)
        for k, v in lists.items():
            cur.execute("insert into val.kv_list (key, value) values (%s, %s)", (k, v))
        return True
    return False


def ids(key: str, limit: int) -> list[str]:
    """The newest `limit` ids on a list create() keeps, newest first."""
    if not SHARED:
        return _mem_lists.get(key, [])[:limit]
    return [v for v, in _sql(f"select value from val.kv_list where key = %s and {_ALIVE} order by id desc limit %s", key, limit)]


def delete(key: str) -> None:
    if not SHARED:
        _mem.pop(key, None)
        _mem_exp.pop(key, None)
        _mem_lists.pop(key, None)
        return
    try:
        _sql("with l as (delete from val.kv_list where key = %s) delete from val.kv where key = %s", key, key)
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
    _sql(f"with l as (update val.kv_list set expires_at = {_UNTIL} where key = %s and {_ALIVE}) "
         f"insert into val.kv_list (key, value, expires_at) values (%s, %s, {_UNTIL})", ttl_s, key, key, raw, ttl_s)


def pop_all(key: str, limit: int = 50) -> list[Any]:
    """Take everything queued at `key`, oldest first."""
    if not SHARED:
        items, _mem_lists[key] = _mem_lists.get(key, [])[:limit], _mem_lists.get(key, [])[limit:]
        return [json.loads(x) for x in items]
    rows = _sql(f"delete from val.kv_list where id in (select id from val.kv_list where key = %s and {_ALIVE} "
                "order by id limit %s for update skip locked) returning id, value", key, limit)
    return [json.loads(raw) for _, raw in sorted(rows)]


def length(key: str) -> int:
    if not SHARED:
        return len(_mem_lists.get(key, []))
    return _sql(f"select count(*) from val.kv_list where key = %s and {_ALIVE}", key)[0][0]


def incr(key: str, ttl_s: int) -> int:
    """Count one more at `key`. Raises on a store error, so a limit never quietly stops counting."""
    if not SHARED:
        with _mem_lock:
            n = int(_mem[key]) + 1 if _alive(key) else 1
            _mem[key] = str(n)
            if n == 1:
                _mem_exp[key] = time.time() + ttl_s
            return n
    n = int(_sql(
        f"""insert into val.kv as was (key, value, expires_at) values (%s, '1', {_UNTIL}) on conflict (key) do update set
        value = case when was.expires_at <= now() then '1' else (was.value::bigint + 1)::text end,
        expires_at = case when was.expires_at <= now() then excluded.expires_at else was.expires_at end returning value""", key, ttl_s)[0][0])
    _tidy()
    return n
