"""Says "this has something new" to every open page and app, at once, whichever copy of the backend they're
connected to.

`tell` wakes whoever is in `listen` for that order. In this process that's direct. Between copies it goes through
Supabase Realtime (realtime.py): each copy with someone listening keeps one connection open. A lost signal is only
a delay, since listeners also look again every few seconds. Pages showing a cart hear from Realtime themselves.
"""
import asyncio
import logging
import threading
import time
from contextlib import contextmanager
from typing import Iterator

from app.store import realtime

log = logging.getLogger("val.live")

_lock = threading.Lock()
_rooms: dict[str, set[tuple[asyncio.AbstractEventLoop, asyncio.Event]]] = {}
_reader: threading.Thread | None = None


def _wake(oid: str | None = None) -> None:
    """Everyone listening for this order, or everyone."""
    with _lock:
        who = [w for room, all_ in _rooms.items() if oid in (None, room) for w in all_]
    for loop, event in who:
        try:
            loop.call_soon_threadsafe(event.set)
        except RuntimeError:
            pass  # that loop has ended


def tell(oid: str) -> None:
    _wake(oid)
    realtime.changed(realtime.topic("copies", ""), {"o": realtime.topic("order", oid)})


def cart(cid: str) -> None:
    """This member's or guest's cart has changed: any page showing it looks again."""
    realtime.changed(realtime.topic("cart", cid))


@contextmanager
def listen(oid: str) -> Iterator[asyncio.Event]:
    """An event that's set whenever there's something new about this order. Clear it, then look."""
    global _reader
    me = (asyncio.get_running_loop(), asyncio.Event())
    with _lock:
        _rooms.setdefault(oid, set()).add(me)
        if realtime.ON and _reader is None:
            _reader = threading.Thread(target=_read, name="val-live", daemon=True)
            _reader.start()
    try:
        yield me[1]
    finally:
        with _lock:
            _rooms[oid].discard(me)
            if not _rooms[oid]:
                del _rooms[oid]


def _heard(signal: dict | None) -> None:
    if signal is None:
        return _wake()  # just connected: something may have been said before that
    with _lock:
        rooms = [oid for oid in _rooms if realtime.topic("order", oid) == signal.get("o")]
    for oid in rooms:
        _wake(oid)


def _read() -> None:
    """Follow the other copies for as long as anyone here is listening."""
    global _reader
    wait = 1.0
    while True:
        with _lock:
            if not _rooms:
                _reader = None
                return
        began = time.monotonic()
        try:
            realtime.follow(realtime.topic("copies", ""), _heard, lambda: bool(_rooms))
            continue
        except Exception as e:  # whatever it is, this must go on: nothing else would start it again
            log.warning("live signal lost, trying again: %s: %s", type(e).__name__, e)
        wait = 1.0 if time.monotonic() - began > 60 else min(wait * 2, 30)
        time.sleep(wait)
