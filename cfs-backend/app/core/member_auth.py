"""Customers signing in: their mobile number, and a one-time code Val texts to it.

The shop keeps a random token in an httpOnly cookie and sends it here as x-member-session. Who a request is
for always comes from that token. An account the page names is never believed.
"""
import secrets
from typing import Any

from fastapi import Header

from app.core import codes
from app.store import accounts, admins, kv

SESSION, TICKET = "club:member:session:", "club:member:ticket:"
SESSION_TTL_S = 60 * 60 * 24 * 30
TICKET_TTL_S = 60 * 60  # long enough to finish joining
WORDS = "is your Val code. It works for 10 minutes. Don't share it."


async def send_code(phone: str, visitor: str) -> str:
    d = admins.phone10(phone)
    if not d:
        raise codes.Limited("Enter a 10-digit US mobile number.")
    return await codes.send("member", d, visitor, WORDS)


def verify(phone: str, request: str, code: str) -> dict[str, Any] | None:
    """The number is theirs: {"token", "account"} when it has an account, else {"ticket"} to join with."""
    d = admins.phone10(phone)
    if not d or not codes.check("member", d, request, code):
        return None
    if a := accounts.by_phone(d):
        return {"token": start(a), "account": a}
    ticket = secrets.token_urlsafe(24)
    kv.save(TICKET + codes.digest(ticket), {"phone": d}, TICKET_TTL_S)
    return {"ticket": ticket}


def ticket(raw: str) -> dict[str, Any] | None:
    """Someone who is joining: the number they confirmed, and their ID check once it has passed."""
    return kv.fetch(TICKET + codes.digest(raw)) if raw else None


def note_id(raw: str, check: dict[str, Any]) -> None:
    kv.change(TICKET + codes.digest(raw), lambda t: {**t, "id_check": check} if t else None, TICKET_TTL_S)


def end_ticket(raw: str) -> None:
    kv.delete(TICKET + codes.digest(raw))


def start(a: dict[str, Any]) -> str:
    token = secrets.token_urlsafe(32)
    kv.save(SESSION + codes.digest(token), {"id": a["id"]}, SESSION_TTL_S)
    return token


def sign_out(token: str) -> None:
    if token:
        kv.delete(SESSION + codes.digest(token))


def who(token: str) -> dict[str, Any] | None:
    s = kv.fetch(SESSION + codes.digest(token)) if token else None
    return accounts.get(s["id"]) if s else None


def maybe(x_member_session: str = Header(default="")) -> dict[str, Any] | None:
    """A route dependency: the signed-in customer, or None for a guest."""
    return who(x_member_session)


def signed_in(x_member_session: str = Header(default="")) -> dict[str, Any]:
    a = who(x_member_session)
    if not a:
        raise admins.Refused(401, "Sign in to your Val account.")
    return a
