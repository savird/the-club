"""Customers' accounts. An account belongs to a mobile number: the customer proves it's theirs with a texted
code (core/member_auth.py), and that number is also how Val knows them when they text or call.

An account is only made after the number is confirmed and the ID check passed (api/account.py).
"""
import re
import secrets
import time
from datetime import datetime, timedelta, timezone
from typing import Any

from app.store import kv
from app.store.admins import phone10

KEY, PHONE, INDEX = "club:account:", "club:account-phone:", "club:accounts"
MAX_ADDRESSES = 6
AZ = timezone(timedelta(hours=-7))


def pretty(phone: str) -> str:
    d = phone10(phone) or ""
    return f"({d[:3]}) {d[3:6]}-{d[6:]}" if d else phone


def get(mid: str | None) -> dict[str, Any] | None:
    return kv.fetch(KEY + mid) if mid and re.fullmatch(r"[\w-]{1,40}", mid) else None


def by_phone(phone: str) -> dict[str, Any] | None:
    """The account with this mobile number. Strict about what counts as a number (admins.phone10)."""
    d = phone10(phone)
    return get(kv.fetch(PHONE + d)) if d else None


def recent(limit: int = 200) -> list[dict[str, Any]]:
    """The newest accounts, newest first."""
    return [a for a in kv.fetch_all([KEY + i for i in kv.ids(INDEX, limit)]) if a]


def some(mids: set[str]) -> dict[str, dict[str, Any]]:
    """Several accounts at once, by id."""
    want = sorted(m for m in mids if m)
    return {a["id"]: a for a in kv.fetch_all([KEY + m for m in want]) if a}


def name(a: dict[str, Any] | None) -> str:
    return " ".join(p for p in ((a or {}).get("first"), (a or {}).get("last")) if p)


def create(phone: str, *, first: str, last: str, email: str, plan: str, id_checked_at: float, mid: str | None = None) -> dict[str, Any] | None:
    """A new account, or None when the number already has one."""
    d = phone10(phone)
    if not d:
        raise ValueError("Enter a 10-digit US mobile number.")
    now = time.time()
    a = {"id": mid or "m_" + secrets.token_hex(8), "first": first, "last": last, "email": email, "phone": pretty(d), "plan": plan,
         "since": f"{datetime.fromtimestamp(now, AZ):%B %Y}", "created_at": now, "id_checked_at": id_checked_at, "addresses": []}
    return a if kv.create({PHONE + d: a["id"], KEY + a["id"]: a}, {INDEX: a["id"]}) else None


def save_address(mid: str, line: str, label: str, location: list[float] | None) -> dict[str, Any] | None:
    """Add a delivery address, or move it to the front if it's already there. The first one is the default:
    it's where orders placed by text or by the team go unless they say otherwise."""
    def edit(a: dict | None) -> dict | None:
        if not a:
            return None
        known = next((x for x in a["addresses"] if x["line"].lower() == line.lower()), None)
        entry = {"id": known["id"] if known else "a" + secrets.token_hex(3), "label": label, "line": line, "location": location or (known or {}).get("location")}
        a["addresses"] = [entry, *(x for x in a["addresses"] if x is not known)][:MAX_ADDRESSES]
        return a

    return kv.change(KEY + mid, edit)


def address(a: dict[str, Any], ref: str | None) -> dict[str, Any] | None:
    """The saved address a word names (its id or label), or the default when no word is given."""
    if not ref:
        return next(iter(a["addresses"]), None)
    return next((x for x in a["addresses"] if ref.strip().lower() in (x["id"], x["label"].lower())), None)
