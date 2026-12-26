"""Signing in to the dashboard: an approved admin number, and a one-time code Val texts to it.

The browser holds a random token (the shop keeps it in an httpOnly cookie and sends it here as
x-admin-session). Each request looks the token up and checks that its number is still on the list.
"""
import asyncio
import hashlib
import hmac
import logging
import secrets
import time
from typing import Any

from fastapi import Header

from app.store import admins, kv

log = logging.getLogger("val.admin")

CODE_TTL_S = 10 * 60
CODE_TRIES = 5
CODES_PER_HOUR = 5
RESEND_S = 30
SESSION_TTL_S = 60 * 60 * 12

CODE, SESSION = "club:admin:code:", "club:admin:session:"


def _hash(*parts: str) -> str:
    return hashlib.sha256(":".join(parts).encode()).hexdigest()


async def send_code(phone: str) -> None:
    """Text a sign-in code, if the number is on the list. The caller answers the same either way, so
    the sign-in page doesn't tell a stranger which numbers are admins."""
    a = admins.get(phone)
    if not a:
        return
    d = a["phone"]
    if not kv.claim(f"club:admin:wait:{d}", RESEND_S):
        return
    if kv.incr(f"club:admin:codes:{d}:{int(time.time() // 3600)}", 60 * 60 * 2) > CODES_PER_HOUR:
        log.warning("too many sign-in codes for an admin number this hour")
        return
    code, nonce = f"{secrets.randbelow(10**6):06d}", secrets.token_hex(8)
    from app.channels import sms_bridge

    try:
        kv.save(CODE + d, {"hash": _hash(nonce, code), "nonce": nonce}, CODE_TTL_S)
        await asyncio.to_thread(sms_bridge._send, f"+1{d}", f"{code} is your Val team sign-in code. It works for 10 minutes. Don't share it.")
    except Exception as e:
        log.error("couldn't text a sign-in code: %s", e)


def sign_in(phone: str, code: str) -> tuple[str, dict[str, Any]] | None:
    """(session token, admin) for the right code, else None. A code works once and allows a few tries."""
    a = admins.get(phone)
    sent = kv.get(CODE + a["phone"]) if a else None
    if not a or not sent:
        return None
    if kv.incr(f"club:admin:tries:{sent['nonce']}", CODE_TTL_S) > CODE_TRIES:
        return None
    if not hmac.compare_digest(sent["hash"], _hash(sent["nonce"], code.strip())):
        return None
    if not kv.claim(f"club:admin:used:{sent['nonce']}", CODE_TTL_S):
        return None
    kv.delete(CODE + a["phone"])
    token = secrets.token_urlsafe(32)
    kv.save(SESSION + _hash(token), {"phone": a["phone"], "id": a["id"]}, SESSION_TTL_S)
    return token, a


def sign_out(token: str) -> None:
    if token:
        kv.delete(SESSION + _hash(token))


def who(token: str) -> dict[str, Any] | None:
    """The admin this session belongs to, if the number is still on the list."""
    try:
        s = kv.fetch(SESSION + _hash(token)) if token else None
        a = admins.get(s["phone"], strict=True) if s else None
    except OSError:  # not the same as signed out: the dashboard keeps trying
        raise admins.Refused(503, "Couldn't check your sign-in. Trying again.")
    return a if a and a["id"] == s["id"] else None


def require(action: str):
    """A route dependency: the signed-in admin, or 401 / 403 if they may not do this."""
    assert action in admins.ACTIONS, action

    def dep(x_admin_session: str = Header(default="")) -> dict[str, Any]:
        a = who(x_admin_session)
        admins.check(a, action)
        return a

    return dep


def signed_in(x_admin_session: str = Header(default="")) -> dict[str, Any]:
    """Any role; the route checks the action itself."""
    a = who(x_admin_session)
    if not a:
        raise admins.Refused(401, "Sign in as an admin.")
    return a


def profile(a: dict[str, Any]) -> dict[str, Any]:
    return {"phone": a["phone"], "name": a["name"], "role": a["role"], "actions": admins.allowed_actions(a)}
