"""The short code someone reads out on the phone so the team can open their cart.

A code names exactly one cart, a guest's or a member's, and stops working after two hours. It opens nothing by
itself: only a signed-in team member can look one up (channels/support.py), and wrong guesses are limited.
Six characters from 25 is 244 million codes, against ten wrong tries in ten minutes.
"""
import re
import secrets
import time
from typing import Any

from app.store import kv

CODE, OF = "club:cart-code:", "club:cart-code-of:"
ALPHABET = "ACDEFGHJKMNPQRTUVWXY34679"  # nothing that sounds or looks like something else
LENGTH = 6
TTL_S = 2 * 60 * 60
RENEW_S = 20 * 60  # with less than this left, whoever opens the screen gets a new one
KEEP_S = 24 * 60 * 60  # an expired code is remembered this long, to say so, and isn't given to anyone else
MISSES, MISS_WINDOW_S = 10, 10 * 60


def clean(code: str | None) -> str:
    return re.sub(r"[\s-]", "", (code or "").upper())


def looks_like(code: str | None) -> bool:
    return bool(re.fullmatch(f"[{ALPHABET}]{{{LENGTH}}}", clean(code)))


def issue(cart: str) -> dict[str, Any]:
    """This cart's code, {"code", "expires"}: the one it has, or a new one."""
    now = time.time()
    good = lambda c: c and c["expires"] - now > RENEW_S  # noqa: E731
    if good(have := kv.fetch(OF + cart)):
        return have
    while True:
        code = "".join(secrets.choice(ALPHABET) for _ in range(LENGTH))
        if kv.claim(CODE + code, KEEP_S):
            break
    new = {"code": code, "expires": now + TTL_S}
    kv.save(CODE + code, {"cart": cart, **new}, KEEP_S)
    kept = kv.change(OF + cart, lambda c: None if good(c) else new, TTL_S)  # two tabs asking at once get the same one
    if kept["code"] != code:
        kv.delete(CODE + code)
    return kept


def find(code: str | None) -> dict[str, Any] | None:
    """{"cart", "code", "expires"}, which may have expired, or None. Staff lookups go through support.open_code."""
    found = kv.fetch(CODE + clean(code)) if looks_like(code) else None
    return found if isinstance(found, dict) else None


def live(code: str | None) -> dict[str, Any] | None:
    found = find(code)
    return found if found and found["expires"] > time.time() else None


# ------------------------------------------------------------ limiting guesses, per team member

def _misses(who: str) -> str:
    return f"club:cart-code-misses:{who}:{int(time.time() // MISS_WINDOW_S)}"


def limited(who: str) -> bool:
    return int(kv.fetch(_misses(who)) or 0) >= MISSES


def missed(who: str) -> None:
    kv.incr(_misses(who), MISS_WINDOW_S * 2)


def opened(who: str, code: str, now: bool = False) -> bool:
    """Has this person already opened this code? (`now`: they just did.) Then a limit doesn't shut them out of it."""
    key = f"club:cart-code-opened:{who}:{clean(code)}"
    if now:
        kv.save(key, 1, TTL_S)
    return now or bool(kv.fetch(key))
