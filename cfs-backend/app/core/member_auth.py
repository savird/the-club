"""Customers signing in: a username and password. A texted code is only for getting back in: a forgotten
password, or an account from before there were passwords.

The shop keeps a random token in an httpOnly cookie and sends it here as x-member-session. Who a request is
for always comes from that token. An account the page names is never believed.
"""
import asyncio
import logging
import secrets
import time
from typing import Any

from fastapi import Header

from app.core import codes, passwords
from app.core.admin_auth import ANSWER_S
from app.store import accounts, admins, kv

log = logging.getLogger("val.member")

SESSION, TICKET = "club:member:session:", "club:member:ticket:"
RESET = "club:member:reset:"
RESET_TTL_S = 15 * 60
SESSION_TTL_S = 60 * 60 * 24 * 30
TICKET_TTL_S = 60 * 60  # long enough to finish joining
ID_LINK = "club:member:id-link:"
ID_LINK_TTL_S = 10 * 60
WORDS = "is your Val code to set a new password. It works for 10 minutes. Don't share it."


def sign_in(username: str, password: str, visitor: str) -> tuple[str, dict[str, Any]] | None:
    """(session token, account), or None. The answer and the time it takes are the same for a wrong password and
    a username nobody has. Raises passwords.TooMany."""
    passwords.count_try("member", username, visitor)
    found = accounts.login(username)
    if not passwords.matches(password, (found or {}).get("hash")):
        return None
    a = accounts.get(found["id"])
    if not a:
        return None
    passwords.right("member", username, visitor)
    return start(a), a


# ---------- joining ----------


def new_ticket(details: dict[str, Any]) -> str:
    """Someone is joining: what they've given so far, kept here until the account is made."""
    raw = secrets.token_urlsafe(24)
    kv.save(TICKET + codes.digest(raw), {"mid": "m_" + secrets.token_hex(8), **details}, TICKET_TTL_S)
    return raw


def ticket(raw: str) -> dict[str, Any] | None:
    return kv.fetch(TICKET + codes.digest(raw)) if raw else None


def note_id(raw: str, check: dict[str, Any]) -> None:
    kv.change(TICKET + codes.digest(raw), lambda t: {**t, "id_check": check} if t else None, TICKET_TTL_S)


def end_ticket(raw: str) -> None:
    kv.delete(TICKET + codes.digest(raw))


# A code on the computer's screen lets a phone take the ID photos. All it opens is that one check, for the name and
# birth date the computer gave. Only the newest code for a sign-up works, for 10 minutes until it's scanned and
# 10 more after that. How it's going is kept on the ticket, for the computer to ask about.


def id_link(raw: str, name: str, dob: str) -> str | None:
    link = secrets.token_urlsafe(24)
    at, of = codes.digest(link), codes.digest(raw)
    if not raw or not kv.change(TICKET + of, lambda t: {**t, "id_phone": {"link": at, "state": "waiting"}} if t else None, TICKET_TTL_S):
        return None
    kv.save(ID_LINK + at, {"ticket": of, "name": name, "dob": dob}, ID_LINK_TTL_S)
    return link


def id_link_state(raw: str, link: str) -> str | None:
    """waiting, open, reading, retry or done; "ended" when this code no longer works. None: the sign-up is gone."""
    t, at = ticket(raw), codes.digest(link)
    if not t:
        return None
    now = t.get("id_phone") or {}
    if now.get("link") != at:
        return "ended"
    return now["state"] if now["state"] == "done" or kv.fetch(ID_LINK + at) else "ended"


def from_phone(link: str) -> dict[str, Any] | None:
    """What a phone's code is for, with how it's going, or None if the code doesn't work (any more)."""
    at = codes.digest(link)
    r = kv.fetch(ID_LINK + at) if link else None
    now = ((kv.fetch(TICKET + r["ticket"]) or {}).get("id_phone") or {}) if r else {}
    if now.get("link") != at:
        return None
    if now["state"] == "waiting" and phone_says({**r, "link": at}, "open"):
        kv.save(ID_LINK + at, r, ID_LINK_TTL_S)
    return {**r, "link": at, "state": now["state"]}


def phone_says(r: dict[str, Any], state: str, check: dict[str, Any] | None = None) -> bool:
    """Notes how it's going, and the ID check once there is one. False if a newer code took over, or it's done."""
    noted = []

    def edit(t: dict | None) -> dict | None:
        noted.clear()
        now = (t or {}).get("id_phone") or {}
        if now.get("link") != r["link"] or now["state"] == "done":
            return None
        noted.append(1)
        return {**t, "id_phone": {**now, "state": state}, **({"id_check": check} if check else {})}

    kv.change(TICKET + r["ticket"], edit, TICKET_TTL_S)
    return bool(noted)


# ---------- getting back in ----------


async def send_code(phone: str, visitor: str) -> str:
    """Text a code, if the number is on an account. The answer is the same either way, and takes as long, so a
    stranger can't learn who is a customer."""
    d = admins.phone10(phone)
    if not d:
        raise codes.Limited("Enter a 10-digit US mobile number.")
    began, request = time.monotonic(), secrets.token_urlsafe(18)
    if accounts.by_phone(d):
        try:
            request = await codes.send("member", d, visitor, WORDS)
        except codes.Limited as e:
            log.warning("no reset code sent: %s", e)
    await asyncio.sleep(max(0.0, ANSWER_S - (time.monotonic() - began)))
    return request


def verify(phone: str, request: str, code: str) -> tuple[str, dict[str, Any]] | None:
    """(a reset ticket, the account) when the code proves the number is theirs."""
    d = admins.phone10(phone)
    a = accounts.by_phone(d) if d and codes.check("member", d, request, code) else None
    if not a:
        return None
    raw = secrets.token_urlsafe(24)
    kv.save(RESET + codes.digest(raw), {"id": a["id"]}, RESET_TTL_S)
    return raw, a


def resetting(raw: str) -> dict[str, Any] | None:
    r = kv.fetch(RESET + codes.digest(raw)) if raw else None
    return accounts.get(r["id"]) if r else None


def end_reset(raw: str) -> None:
    kv.delete(RESET + codes.digest(raw))


# ---------- sessions ----------


def start(a: dict[str, Any]) -> str:
    token = secrets.token_urlsafe(32)
    kv.save(SESSION + codes.digest(token), {"id": a["id"], "v": a.get("login_v")}, SESSION_TTL_S)
    return token


def sign_out(token: str) -> None:
    if token:
        kv.delete(SESSION + codes.digest(token))


def who(token: str) -> dict[str, Any] | None:
    s = kv.fetch(SESSION + codes.digest(token)) if token else None
    a = accounts.get(s["id"]) if s else None
    return a if a and a.get("login_v") == s.get("v") else None  # a new password ends the sign-ins from before it


def maybe(x_member_session: str = Header(default="")) -> dict[str, Any] | None:
    """A route dependency: the signed-in customer, or None for a guest."""
    return who(x_member_session)


def signed_in(x_member_session: str = Header(default="")) -> dict[str, Any]:
    a = who(x_member_session)
    if not a:
        raise admins.Refused(401, "Sign in to your Val account.")
    return a
