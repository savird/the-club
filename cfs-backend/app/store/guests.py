"""Guests: shoppers who haven't signed in, each with their own cart.

A guest's `id` is long, random and known only to their browser: it opens their cart. To let the team find
it on a call they read out a short cart code instead (cart_codes.py), which expires.

When a guest joins (or signs in) their cart moves to the member's, and the record remembers which
member, so a team member still on the phone with them keeps editing the right cart.
"""
import re
import secrets
import time
from typing import Any

from app.store import call_log, cart_codes, kv

KEY = "club:guest:"
TTL_S = 60 * 60 * 24 * 14  # as long as a cart


def create() -> dict[str, Any]:
    g = {"id": "g_" + secrets.token_hex(16), "at": time.time(), "member": None}
    kv.save(KEY + g["id"], g, TTL_S)
    return g


def get(gid: str | None) -> dict[str, Any] | None:
    return kv.fetch(KEY + gid) if gid and re.fullmatch(r"g_[0-9a-f]{32}", gid) else None


def by_code(code: str | None) -> dict[str, Any] | None:
    """The guest whose cart this code opens, while it lasts."""
    found = cart_codes.live(code)
    return get(found["cart"]) if found else None


def touch(g: dict[str, Any]) -> None:
    """Keep a guest who is still shopping."""
    update(g["id"])


def update(gid: str, **fields: Any) -> None:
    if g := get(gid):
        kv.change(KEY + gid, lambda now: {**(now or g), **fields}, TTL_S)


def joined(g: dict[str, Any], member: str) -> None:
    update(g["id"], member=member, details=None)


def find(phone: str) -> list[tuple[str, dict[str, Any], str]]:
    """(cart code, guest, phone) for the number someone asked to be called on, while their code lasts."""
    digits = re.sub(r"\D", "", phone)[-10:]
    if len(digits) != 10:
        return []
    calls = {c["guest"]: c["phone"] for c in reversed(call_log.all_calls()) if c.get("guest") and c["phone"].endswith(digits)}
    return [(code, g, p) for code, p in calls.items() if (g := by_code(code))]
