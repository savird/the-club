"""A one-time link to set a driver's password, so a password never travels by text.

An admin asks for it by text and gets the link. The page (/driver-password) keeps the token after the #, so
it's never in a server's address log. Only a hash is stored. It works once, for a short time, only while the
admin who asked is still allowed to do this, and a newer link for the same driver replaces it.
"""
import secrets
from typing import Any

from app.channels import team
from app.core import codes
from app.store import admin_log, admins, kv

KEY, NEWEST, USED = "club:driver-reset:", "club:driver-reset-for:", "club:driver-reset-used:"
TTL_S = 30 * 60
GONE = "This link has expired or was already used. Ask for a new one."


def link(admin: dict[str, Any], driver: dict[str, Any]) -> str:
    from app.channels import sms_bridge

    base = sms_bridge._link_base()
    if not base.startswith("https://") and not sms_bridge.DRY_RUN:
        raise team.TeamError(409, "Val doesn't know the site's address yet, so there's no link to send. Open the site once, then try again.")
    token = secrets.token_urlsafe(32)
    h = codes.digest(token)
    kv.save(KEY + h, {"driver": driver["id"], "name": driver["name"], "phone": admin["phone"], "admin": admin["id"]}, TTL_S)
    kv.save(NEWEST + driver["id"], h, TTL_S)
    return f"{base}/driver-password#{token}"


def _open(token: str) -> tuple[str, dict[str, Any], dict[str, Any]]:
    h = codes.digest(token)
    r = kv.fetch(KEY + h)
    a = admins.get(r["phone"], strict=True) if r else None
    if not r or not a or a["id"] != r["admin"] or kv.fetch(NEWEST + r["driver"]) != h or kv.fetch(USED + h):
        raise team.TeamError(404, GONE)
    return h, r, a


def look(token: str) -> dict[str, str]:
    """Whose password it sets. Opening the page doesn't use the link up."""
    return {"name": _open(token)[1]["name"]}


async def use(token: str, password: str) -> dict[str, str]:
    h, r, a = _open(token)
    if not kv.claim(USED + h, TTL_S):
        raise team.TeamError(404, GONE)
    try:
        entry = admin_log.start(a, "set driver password", via="one-time link")
        admin_log.before(entry, f"driver {r['name']}", "old password")
        await team.set_driver_password(a, r["driver"], password)
    except Exception:  # e.g. too short: the password is as it was, so they can try again
        kv.delete(USED + h)
        raise
    kv.save(KEY + h, None, 60)
    admin_log.after(entry, "new password")
    admin_log.done(entry, "done")
    return {"name": r["name"]}
