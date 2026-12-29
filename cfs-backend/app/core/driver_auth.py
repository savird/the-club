"""Signing in to the driver app: the username and password staff gave the driver (store/drivers.py).

It opens the driver app only, never the dashboard. The driver is looked up again on every request, so
disabling or deleting one, or setting a new password, ends their access from the next request.
"""
import secrets
from typing import Any

from fastapi import Depends, Header

from app.core import codes, passwords
from app.store import admins, drivers, kv

SESSION_TTL_S = 60 * 60 * 12
SESSION = "club:driver:session:"


def start(d: dict[str, Any]) -> str:
    token = secrets.token_urlsafe(32)
    kv.save(SESSION + codes.digest(token), {"id": d["id"], "v": d["v"]}, SESSION_TTL_S)
    return token


def sign_in(username: str, password: str, visitor: str = "") -> str | None:
    """A session token, or None. A disabled driver gets the same answer as a wrong password. Raises
    passwords.TooMany."""
    passwords.count_try("driver", username, visitor)
    d = drivers.by_username(username)
    if not passwords.matches(password, d["hash"] if d and d["active"] else None):
        return None
    passwords.right("driver", username, visitor)
    return start(d)


def sign_out(token: str) -> None:
    if token:
        kv.delete(SESSION + codes.digest(token))


def who(token: str) -> dict[str, Any] | None:
    s = kv.fetch(SESSION + codes.digest(token)) if token else None
    d = drivers.find(s.get("id")) if s else None
    return drivers.public(d) if d and d["active"] and secrets.compare_digest(d["v"], s.get("v") or "") else None


def signed_in(x_driver_session: str = Header(default="")) -> dict[str, Any]:
    """A route dependency: the signed-in driver, or 401."""
    d = who(x_driver_session)
    if not d:
        raise admins.Refused(401, "Sign in to drive.")
    return d


def own(did: str, me: dict[str, Any] = Depends(signed_in)) -> dict[str, Any]:
    """For /driver/{did}/...: the signed-in driver, who may only ever be that one."""
    if did != me["id"]:
        raise admins.Refused(403, "That's another driver's.")
    return me
