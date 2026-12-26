"""Guests: shoppers who haven't signed in, each with their own cart.

A guest has two names. `id` is long, random and known only to their browser: it opens their cart.
`code` is four characters they can read out on the phone, and is how the team finds that cart. A
code opens nothing by itself; only the signed-in team can look one up.

When a guest joins (or signs in) their cart moves to the member's, and the record remembers which
member, so a team member still on the phone with them keeps editing the right cart.
"""
import re
import secrets
import time
from typing import Any

from app.store import call_log, kv

KEY, CODE = "club:guest:", "club:guest-code:"
TTL_S = 60 * 60 * 24 * 14  # as long as a cart
ALPHABET = "ACDEFGHJKMNPQRTUVWXY34679"  # nothing that sounds or looks like something else


def _save(g: dict[str, Any]) -> dict[str, Any]:
    kv.save(KEY + g["id"], g, TTL_S)
    kv.save(CODE + g["code"], g["id"], TTL_S)
    return g


def create() -> dict[str, Any]:
    while True:
        code = "".join(secrets.choice(ALPHABET) for _ in range(4))
        if kv.claim(CODE + code, TTL_S):
            return _save({"id": "g_" + secrets.token_hex(16), "code": code, "at": time.time(), "member": None})


def get(gid: str | None) -> dict[str, Any] | None:
    return kv.fetch(KEY + gid) if gid and re.fullmatch(r"g_[0-9a-f]{32}", gid) else None


def by_code(code: str | None) -> dict[str, Any] | None:
    code = re.sub(r"[^A-Z0-9]", "", (code or "").upper())
    return get(kv.fetch(CODE + code)) if len(code) == 4 else None


def touch(g: dict[str, Any]) -> None:
    """Keep a guest who is still shopping."""
    update(g["id"])


def update(gid: str, **fields: Any) -> None:
    if g := get(gid):
        kv.change(KEY + gid, lambda now: {**(now or g), **fields}, TTL_S)
        kv.save(CODE + g["code"], gid, TTL_S)


def joined(g: dict[str, Any], member: str) -> None:
    update(g["id"], member=member, details=None)


def find(q: str) -> list[tuple[dict[str, Any], str]]:
    """(guest, the number they gave) for a cart code, or for the number someone asked to be called on."""
    digits = re.sub(r"\D", "", q)[-10:]
    calls = [c for c in call_log.all_calls() if c.get("guest")]
    codes = [c["guest"] for c in calls if len(digits) == 10 and c["phone"].endswith(digits)]
    phones = {c["guest"]: c["phone"] for c in reversed(calls)}
    found = [by_code(q), *(by_code(c) for c in codes)]
    return [(g, phones.get(code, "")) for code, g in {g["code"]: g for g in found if g}.items()]
