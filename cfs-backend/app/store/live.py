"""Says "this order has something new" to every open page and app, at once, whichever copy of the backend
they're connected to.

`tell` wakes whoever is in `listen` for that order. In this process that's direct. Between copies it goes
through Redis: each copy with someone listening keeps one subscription open (Upstash's REST SUBSCRIBE, a
stream of server-sent events). A lost signal is only a delay, since listeners also look again every few seconds.
"""
import asyncio
import logging
import threading
import time
import urllib.request
from contextlib import contextmanager
from typing import Iterator

from app.store import kv

log = logging.getLogger("val.live")

CHANNEL = "club:live"
QUIET_S = 40  # nothing on the stream for this long: check that it's still needed, and open it again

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
    if kv.SHARED:
        try:
            kv._redis("PUBLISH", CHANNEL, oid)
        except kv.Unavailable as e:
            log.warning("couldn't tell the other copies about %s: %s", oid, e)


@contextmanager
def listen(oid: str) -> Iterator[asyncio.Event]:
    """An event that's set whenever there's something new about this order. Clear it, then look."""
    global _reader
    me = (asyncio.get_running_loop(), asyncio.Event())
    with _lock:
        _rooms.setdefault(oid, set()).add(me)
        if kv.SHARED and _reader is None:
            _reader = threading.Thread(target=_read, name="val-live", daemon=True)
            _reader.start()
    try:
        yield me[1]
    finally:
        with _lock:
            _rooms[oid].discard(me)
            if not _rooms[oid]:
                del _rooms[oid]


def _read() -> None:
    """Follow the shared channel for as long as anyone here is listening."""
    global _reader
    wait = 1.0
    while True:
        with _lock:
            if not _rooms:
                _reader = None
                return
        try:
            req = urllib.request.Request(f"{kv.URL}/subscribe/{CHANNEL}", method="POST",
                                         headers={"Authorization": f"Bearer {kv.TOKEN}", "Accept": "text/event-stream"})
            with urllib.request.urlopen(req, timeout=QUIET_S) as r:
                _wake()  # something may have been said while this was closed
                for line in r:
                    wait = 1.0
                    kind, _, rest = line.decode(errors="replace").strip().removeprefix("data:").strip().partition(",")
                    if kind == "message":
                        _wake(rest.removeprefix(CHANNEL + ","))
                    with _lock:
                        if not _rooms:
                            _reader = None
                            return
        except TimeoutError:
            continue  # just quiet
        except (OSError, ValueError) as e:
            log.warning("live signal lost, trying again: %s", e)
        time.sleep(wait)
        wait = min(wait * 2, 30)
