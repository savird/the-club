"""Signing in to the driver app: an approved driver number, and a one-time code Val texts to it.

Works like the dashboard's sign-in (admin_auth.py) but is kept apart from it: this opens the driver app
only. VAL_DRIVER_PHONES (comma-separated) lists the numbers. It's checked on every request, so removing a
number signs it out right away.
"""
import asyncio
import logging
import os
import secrets
import time

from fastapi import Header

from app.core import codes
from app.core.admin_auth import ANSWER_S
from app.store import admins, kv

log = logging.getLogger("val.driver")

SESSION_TTL_S = 60 * 60 * 12
SESSION = "club:driver:session:"
WORDS = "is your Val Driver sign-in code. It works for 10 minutes. Don't share it."


def approved(phone: str) -> str | None:
    """The number as its 10 digits if it may drive, else None."""
    d = admins.phone10(phone)
    return d if d and d in {admins.phone10(p) for p in os.getenv("VAL_DRIVER_PHONES", "").split(",")} else None


async def send_code(phone: str, visitor: str = "") -> str:
    """Text a code if the number is approved. The answer is the same, and takes as long, either way, so
    a stranger can't learn which numbers are drivers'."""
    began = time.monotonic()
    request = secrets.token_urlsafe(18)
    if d := approved(phone):
        try:
            request = await codes.send("driver", d, visitor, WORDS)
        except codes.Limited as e:
            log.warning("no driver sign-in code sent: %s", e)
    await asyncio.sleep(max(0.0, ANSWER_S - (time.monotonic() - began)))
    return request


def start(d: str) -> str:
    token = secrets.token_urlsafe(32)
    kv.save(SESSION + codes.digest(token), {"phone": d}, SESSION_TTL_S)
    return token


def sign_in(phone: str, request: str, code: str) -> str | None:
    """A session token for the right code, else None."""
    d = approved(phone)
    return start(d) if d and codes.check("driver", d, request, code) else None


def sign_out(token: str) -> None:
    if token:
        kv.delete(SESSION + codes.digest(token))


def signed_in(x_driver_session: str = Header(default="")) -> str:
    """A route dependency: the signed-in driver's number, or 401."""
    s = kv.fetch(SESSION + codes.digest(x_driver_session)) if x_driver_session else None
    d = approved(s["phone"]) if s else None
    if not d:
        raise admins.Refused(401, "Sign in to drive.")
    return d
