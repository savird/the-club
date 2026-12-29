"""Joining takes a text to Val from the number they gave, which shows the phone is theirs.

A number is only noted while someone is joining with it, for a few hours. What the text says isn't kept.
"""
import re
import time

from app.store import kv

KEY = "club:member:texted:"
TTL_S = 3 * 60 * 60


def _ten(number: str) -> str:
    """A US number's ten digits, or "" for anything else (an email address, another country)."""
    m = re.fullmatch(r"1?(\d{10})", re.sub(r"\D", "", number)) if "@" not in number else None
    return m[1] if m else ""


def expect(phone: str) -> dict:
    """Someone is joining with this number: a text from it counts from now on. One that already came still does."""
    return kv.change(KEY + _ten(phone), lambda now: now or {"since": time.time(), "at": None}, TTL_S)


def heard(number: str) -> None:
    """A text came in from this number. Nothing is noted unless someone is joining with it."""
    if ten := _ten(number):
        kv.change(KEY + ten, lambda now: {**now, "at": time.time()} if now and not now["at"] else None, TTL_S)


def came(phone: str) -> bool:
    return bool((kv.fetch(KEY + _ten(phone)) or {}).get("at"))


def done(phone: str) -> None:
    kv.delete(KEY + _ten(phone))
