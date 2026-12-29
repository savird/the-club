"""The PIN an admin texts after "admin". An approved number alone isn't enough: a text's sender can be faked,
and a phone can be left unlocked.

Each admin sets their own on the dashboard (/admin/pin), where they're already signed in. Only a salted hash
is kept. Wrong PINs lock the number's admin texts for a while; the count is kept here, not in the session, so
texting "admin" again doesn't start it over.
"""
import hashlib
import hmac
import re
import secrets
import time
from typing import Any

from app.store import kv

KEY, FAILS, LOCKED = "club:admin:pin:", "club:admin:pin-fails:", "club:admin:pin-lock:"
TRIES = 5
LOCK_S = 30 * 60
COST = 2**14  # tests lower it


def _hash(pin: str, salt: str) -> str:
    return hashlib.scrypt(pin.encode(), salt=bytes.fromhex(salt), n=COST, r=8, p=1).hex()


def _mine(admin: dict[str, Any]) -> dict[str, Any] | None:
    """Tied to their entry on the list: a number removed and added again has to set a new PIN."""
    p = kv.fetch(KEY + admin["phone"])
    return p if p and p["id"] == admin["id"] else None


def is_set(admin: dict[str, Any]) -> bool:
    return _mine(admin) is not None


def save(admin: dict[str, Any], pin: str) -> None:
    if not re.fullmatch(r"\d{6,8}", pin):
        raise ValueError("Use 6 to 8 digits.")
    steps = {(int(b) - int(a)) % 10 for a, b in zip(pin, pin[1:])}
    if len(steps) == 1 and steps <= {0, 1, 9} or pin in admin["phone"]:
        raise ValueError("That one is too easy to guess. Pick another.")
    salt = secrets.token_hex(16)
    kv.save(KEY + admin["phone"], {"id": admin["id"], "salt": salt, "hash": _hash(pin, salt), "at": time.time()})


def locked_for(admin: dict[str, Any]) -> int:
    """Minutes until this number may try again; 0 when it isn't locked."""
    until = kv.fetch(LOCKED + admin["phone"]) or 0
    return max(0, int((until - time.time()) // 60) + 1) if until > time.time() else 0


def check(admin: dict[str, Any], pin: str) -> int | None:
    """None for the right PIN, else how many tries are left (0: locked from now)."""
    n = kv.incr(FAILS + admin["phone"], LOCK_S)  # counted before it's compared, so two texts at once can't share a try
    p = _mine(admin)
    if n <= TRIES and p and hmac.compare_digest(p["hash"], _hash(pin, p["salt"])):
        kv.delete(FAILS + admin["phone"])
        return None
    if n >= TRIES:
        kv.save(LOCKED + admin["phone"], time.time() + LOCK_S, LOCK_S)
        kv.delete(FAILS + admin["phone"])
    return max(0, TRIES - n)
