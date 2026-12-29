"""Says "something changed" through Supabase Realtime, to open pages and to the other copies of the backend.

Only that is ever said: never what changed, whose it is, or an id. Whoever hears it asks the backend again, which
checks who they are. The channels are public (private ones need a Supabase login, which customers don't have), and
the key in the page can send on them too. So a topic can't be worked out without the server's secret, and the most
anyone who learned one could do is make a page look again.
"""
import hashlib
import hmac
import json
import logging
import os
import time
import urllib.request
from typing import Callable

from websockets.exceptions import WebSocketException
from websockets.sync.client import connect

from app.core import config  # noqa: F401  (loads .env files)

log = logging.getLogger("val.realtime")

URL = (os.getenv("SUPABASE_URL") or os.getenv("NEXT_PUBLIC_SUPABASE_URL") or "").rstrip("/")
SECRET = os.getenv("SUPABASE_SECRET_KEY") or ""  # stays here
PUBLIC = os.getenv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY") or os.getenv("SUPABASE_PUBLISHABLE_KEY") or ""  # meant for browsers
ON = bool(URL and SECRET and PUBLIC)
EVENT = "changed"
BEAT_S = 25  # Supabase closes a connection that says nothing for longer
REST_S = 15  # after a failure, don't hold up every save by trying again at once

_rest_until = [0.0]


def topic(kind: str, id_: str) -> str:
    return hmac.new(SECRET.encode(), f"val-live:{kind}:{id_}".encode(), hashlib.sha256).hexdigest()


def page(kind: str, id_: str) -> dict | None:
    """What a page needs to hear about this. None when there's no Realtime: it keeps asking instead."""
    return {"url": URL, "key": PUBLIC, "topic": topic(kind, id_)} if ON else None


def changed(where: str, payload: dict | None = None) -> None:
    """Says so on this topic. A signal that's lost is only a delay, so a failure is never the caller's problem."""
    if not ON or time.monotonic() < _rest_until[0]:
        return
    req = urllib.request.Request(
        f"{URL}/realtime/v1/api/broadcast", method="POST", headers={"apikey": SECRET, "Content-Type": "application/json"},
        data=json.dumps({"messages": [{"topic": where, "event": EVENT, "payload": payload or {}}]}).encode())
    try:
        with urllib.request.urlopen(req, timeout=2):
            pass
    except OSError as e:
        _rest_until[0] = time.monotonic() + REST_S
        log.warning("couldn't send a live signal: %s", e)


def follow(where: str, heard: Callable[[dict | None], None], wanted: Callable[[], bool]) -> None:
    """Calls `heard` with each signal on this topic, and once with None when connected, while `wanted`. Raises
    OSError when the connection is lost."""
    try:
        with connect(f"{URL.replace('http', 'ws', 1)}/realtime/v1/websocket?apikey={PUBLIC}&vsn=1.0.0", open_timeout=8, close_timeout=1) as ws:
            def say(to: str, event: str, body: dict) -> None:
                ws.send(json.dumps({"topic": to, "event": event, "payload": body, "ref": event, "join_ref": "1"}))

            say(f"realtime:{where}", "phx_join", {"config": {"broadcast": {"self": False, "ack": False}, "presence": {"key": ""}, "private": False}})
            beat = answered = time.monotonic()
            while wanted():
                try:
                    m = json.loads(ws.recv(timeout=1))
                except TimeoutError:
                    m = {}
                now = time.monotonic()
                if m:
                    answered = now
                if m.get("event") in ("phx_error", "phx_close") or (m.get("event") == "phx_reply" and m["payload"].get("status") != "ok"):
                    raise OSError("Realtime refused the channel")
                if m.get("event") == "phx_reply" and m.get("ref") == "phx_join":
                    heard(None)
                elif m.get("event") == "broadcast" and m["payload"].get("event") == EVENT:
                    heard(m["payload"].get("payload") or {})
                if now - answered > BEAT_S * 2:
                    raise OSError("Realtime went quiet")
                if now - beat > BEAT_S:
                    beat = now
                    say("phoenix", "heartbeat", {})
    except (WebSocketException, ValueError) as e:
        raise OSError(f"{type(e).__name__}") from None
