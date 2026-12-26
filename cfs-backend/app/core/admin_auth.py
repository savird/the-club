"""Signing in to the dashboard: an approved admin number, and a one-time code Val texts to it.

The browser holds a random token (the shop keeps it in an httpOnly cookie and sends it here as
x-admin-session). Each request looks the token up and checks that its number is still on the list.
"""
import asyncio
import logging
import os
import secrets
import time
from typing import Any

from fastapi import Header

from app.core import codes
from app.store import admins, kv

log = logging.getLogger("val.admin")

SESSION_TTL_S = 60 * 60 * 12
SESSION = "club:admin:session:"
WORDS = "is your Val team sign-in code. It works for 10 minutes. Don't share it."
ANSWER_S = 0.0 if os.getenv("NORA_SMS_DRY_RUN") == "1" else 2.5

_hash = codes.digest


async def send_code(phone: str, visitor: str = "") -> str:
    """Text a sign-in code, if the number is on the list. The answer is the same either way, and takes as
    long, so the sign-in page doesn't tell a stranger which numbers are admins."""
    began = time.monotonic()
    request = secrets.token_urlsafe(18)
    if a := admins.get(phone, strict=True):
        try:
            request = await codes.send("admin", a["phone"], visitor, WORDS)
        except codes.Limited as e:
            log.warning("no sign-in code sent: %s", e)
    await asyncio.sleep(max(0.0, ANSWER_S - (time.monotonic() - began)))
    return request


def sign_in(phone: str, request: str, code: str) -> tuple[str, dict[str, Any]] | None:
    """(session token, admin) for the right code, else None."""
    a = admins.get(phone, strict=True)
    if not a or not codes.check("admin", a["phone"], request, code):
        return None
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
    except kv.Unavailable:  # not the same as signed out: the dashboard keeps trying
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
