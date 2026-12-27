"""Messages between an order's driver and the member who placed it, kept with the order's number for 30 days.

Open from when a driver has the order until it's delivered or canceled; after that it can only be read.
The driver writes in the Val Driver app and the member on their order page. Neither sees the other's number.
"""
import secrets
import time
from typing import Any, Literal

from app.store import kv, live

KEY, HERE = "club:chat:", "club:chat:here:"
KEEP_S = 60 * 60 * 24 * 30
MAX = 200  # to one order
PER_MINUTE = 10  # from one side
LONGEST = 500
HERE_S = 12  # how long "has it on screen" lasts after each look
Side = Literal["driver", "member"]


class Refused(Exception):
    """Not sent, and why, in words for the person writing."""


def is_open(o: dict[str, Any]) -> bool:
    return bool(o.get("driver")) and o["status"] in ("confirmed", "packed", "out")


def _empty() -> dict[str, Any]:
    return {"lines": [], "seen": {"driver": 0, "member": 0}}


def _unread(chat: dict[str, Any], side: Side) -> list[dict[str, Any]]:
    """What the other side wrote that this side hasn't had on screen."""
    return [m for i, m in enumerate(chat["lines"]) if i >= chat["seen"][side] and m["from"] != side]


def read(oid: str, side: Side | None) -> list[dict[str, Any]]:
    """The conversation, oldest first. With a side, it's on that side's screen now."""
    chat = kv.fetch(KEY + oid) or _empty()
    if side and _unread(chat, side):
        n = len(chat["lines"])
        kv.change(KEY + oid, lambda c: c and {**c, "seen": {**c["seen"], side: max(c["seen"][side], n)}}, KEEP_S)
    if side:
        kv.put(HERE + f"{oid}:{side}", 1, HERE_S)
    return [{k: m[k] for k in ("id", "from", "name", "text", "at")} for m in chat["lines"]]


def watching(oid: str, side: Side) -> bool:
    """This side has the conversation on screen, so there's no need to tell them about a new message."""
    return bool(kv.get(HERE + f"{oid}:{side}"))


def left(oid: str, side: Side) -> None:
    """They closed it, so the next message is worth telling them about."""
    try:
        kv.delete(HERE + f"{oid}:{side}")
    except kv.Unavailable:
        pass  # it runs out by itself


def send(o: dict[str, Any], side: Side, name: str, text: str, key: str = "") -> tuple[dict[str, Any], bool]:
    """Add a message: (the message, whether it's new). `key` is the sender's own mark, so a retry adds it once."""
    text = text.strip()[:LONGEST]
    if not text:
        raise Refused("Write a message first.")
    if not is_open(o):
        raise Refused("This order is finished, so messages are closed." if o["status"] in ("delivered", "canceled") else "Messages open once a driver has this order.")
    if old := next((m for m in (kv.fetch(KEY + o["id"]) or _empty())["lines"] if key and m["key"] == key and m["from"] == side), None):
        return old, False
    if kv.incr(f"{KEY}{o['id']}:{side}:{int(time.time() // 60)}", 120) > PER_MINUTE:
        raise Refused("That's a lot of messages at once. Wait a minute, then try again.")
    new = {"id": secrets.token_hex(6), "key": key, "from": side, "name": name, "text": text, "at": time.time()}

    def add(chat: dict | None) -> dict | None:
        chat = chat or _empty()
        if len(chat["lines"]) >= MAX or any(key and m["key"] == key and m["from"] == side for m in chat["lines"]):
            return None
        return {**chat, "lines": [*chat["lines"], new]}

    lines = (kv.change(KEY + o["id"], add, KEEP_S) or _empty())["lines"]
    if any(m["id"] == new["id"] for m in lines):
        live.tell(o["id"])
        return new, True
    if old := next((m for m in lines if key and m["key"] == key and m["from"] == side), None):
        return old, False
    raise Refused("This conversation is full. Call Val instead.")


def waiting(oids: list[str]) -> dict[str, dict[str, Any]]:
    """For the driver's board: how many of each member's messages are unread, and the last of them."""
    out = {}
    for oid, chat in zip(oids, kv.fetch_all([KEY + i for i in oids]) if oids else []):
        new = _unread(chat, "driver") if chat else []
        out[oid] = {"unread": len(new), "last_message": new[-1]["text"] if new else None}
    return out
