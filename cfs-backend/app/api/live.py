"""The conversation between a driver and a member, sent over a WebSocket the moment it changes.

The page and the driver app connect here directly: vercel.json sends /api/live/ to this service, past the
shop. So these check the sign-in cookies themselves. They're SameSite=Lax, so another site can't use them.
What's sent is what GET .../messages answers. Writing is still a POST, which says whether it was sent.
"""
import asyncio
import logging
import threading
import time
from typing import Callable

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from app.api.orders import _seen
from app.core import driver_auth, member_auth
from app.store import kv, live, messages, orders

log = logging.getLogger("val.live")
router = APIRouter(prefix="/api/live")

LOOK_S = 8  # looks again this often even without a signal; also says "still on screen" (messages.HERE_S)
LASTS_S = 270  # then the page connects again: Vercel ends a connection at 300 seconds
GONE, FINISHED = 4404, 4410  # don't connect again

_leaving: set[asyncio.Task] = set()  # kept here so none is dropped before it has run

Look = Callable[[], tuple[dict, bool] | None]  # (what to send, whether more can come); None: not theirs


async def _until_closed(ws: WebSocket) -> None:
    try:
        while True:
            await ws.receive()
    except (WebSocketDisconnect, RuntimeError):
        pass


async def _follow(ws: WebSocket, oid: str, side: messages.Side | None, look: Look) -> None:
    await ws.accept()
    closed = asyncio.create_task(_until_closed(ws))
    until, sent = time.monotonic() + LASTS_S, None
    # If this is cancelled during a look, the look goes on in its thread. One at a time, and none after leaving,
    # so it can't say "on screen" once they've gone.
    one, gone = threading.Lock(), threading.Event()

    def see():
        with one:
            return None if gone.is_set() else look()

    def leave():
        gone.set()
        with one:
            messages.left(oid, side)

    try:
        with live.listen(oid) as news:
            while not closed.done():
                news.clear()
                try:
                    seen = await asyncio.to_thread(see)
                except kv.Unavailable as e:
                    log.warning("%s", e)
                else:
                    if not seen:
                        return await ws.close(GONE)
                    now, more = seen
                    if now != sent:
                        await ws.send_json(now)
                        sent = now
                    if not more:
                        return await ws.close(FINISHED)
                if time.monotonic() > until:
                    return await ws.close(1000)
                waiting = asyncio.create_task(news.wait())
                await asyncio.wait({waiting, closed}, timeout=LOOK_S, return_when=asyncio.FIRST_COMPLETED)
                waiting.cancel()
    except (WebSocketDisconnect, RuntimeError):
        pass  # they left while something was being sent
    finally:
        closed.cancel()
        if side:
            job = asyncio.create_task(asyncio.to_thread(leave))
            _leaving.add(job)
            job.add_done_callback(_leaving.discard)
            await asyncio.shield(job)  # if this is cancelled while every thread is busy, it still gets its turn


@router.websocket("/orders/{oid}")
async def member(ws: WebSocket, oid: str, k: str = ""):
    """The order page: the member, whoever has the texted link (k), or the team, who can only read."""
    def look():
        o = _seen(oid, me, k)
        if o:
            return {"messages": messages.read(oid, "member"), "open": messages.is_open(o)}, o["status"] not in ("delivered", "canceled")
        o = _seen(oid, me, k, ws.cookies.get("val_admin", ""))
        return ({"messages": messages.read(oid, None), "open": False}, o["status"] not in ("delivered", "canceled")) if o else None

    me = await asyncio.to_thread(member_auth.who, ws.cookies.get("val_member", ""))
    mine = await asyncio.to_thread(_seen, oid, me, k)
    await _follow(ws, oid, "member" if mine else None, look)


@router.websocket("/driver/{did}/orders/{oid}")
async def driver(ws: WebSocket, did: str, oid: str):
    """The driver app, with this order's messages on screen."""
    def look():
        me = driver_auth.who(ws.cookies.get("val_driver", ""))
        if not me or me["id"] != did:
            return None
        o = orders.get(oid)
        if not o or (o.get("driver") or {}).get("id") != did:
            return None
        return {"messages": messages.read(oid, "driver"), "open": messages.is_open(o)}, messages.is_open(o)

    await _follow(ws, oid, "driver", look)
