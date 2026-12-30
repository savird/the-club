"""Customers' accounts. They sign in with a username and password (core/member_auth.py). Each account also has
one mobile number, which is how Val knows them when they text or call. The number is what they typed when they
joined; a texted code proves it only when they reset a password.

An account is only made after the ID check passed (api/account.py). The password's hash is kept in a record of its
own, under the username, so nothing that shows an account can show it.
"""
import re
import secrets
import time
from datetime import datetime, timedelta, timezone
from typing import Any

from app.core import passwords
from app.store import kv
from app.store.admins import phone10

KEY, PHONE, INDEX = "club:account:", "club:account-phone:", "club:accounts"
LOGIN = "club:account-login:"  # by username in lower case: {"id", "hash"}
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


def login(username: str) -> dict[str, Any] | None:
    """The sign-in record for a username, in any case: {"id", "hash"}."""
    k = passwords.key(username)
    return kv.fetch(LOGIN + k) if re.fullmatch(r"[a-z0-9._-]{1,40}", k) else None


def by_username(username: str) -> dict[str, Any] | None:
    return get((login(username) or {}).get("id"))


def set_login(a: dict[str, Any], hashed: str, username: str = "") -> dict[str, Any] | None:
    """A new password for an account, which signs it out everywhere. An account from before passwords also gets
    its username here. None when someone else has that username."""
    name = a.get("username") or username
    k, new = LOGIN + passwords.key(name), {"id": a["id"], "hash": hashed}
    if not kv.create({k: new}):
        if (kv.change(k, lambda x: new if x and x["id"] == a["id"] else None) or {}).get("id") != a["id"]:
            return None
    return kv.change(KEY + a["id"], lambda x: {**x, "username": name, "login_v": secrets.token_hex(8)} if x else None)


def recent(limit: int = 200) -> list[dict[str, Any]]:
    """The newest accounts, newest first."""
    return [a for a in kv.fetch_all([KEY + i for i in kv.ids(INDEX, limit)]) if a]


def some(mids: set[str]) -> dict[str, dict[str, Any]]:
    """Several accounts at once, by id."""
    want = sorted(m for m in mids if m)
    return {a["id"]: a for a in kv.fetch_all([KEY + m for m in want]) if a}


def name(a: dict[str, Any] | None) -> str:
    return " ".join(p for p in ((a or {}).get("first"), (a or {}).get("last")) if p)


def create(phone: str, *, first: str, last: str, email: str, plan: str, id_checked_at: float | None, mid: str | None = None,
           username: str = "", hashed: str = "") -> dict[str, Any] | None:
    """A new account, or None when the number or the username already has one."""
    d = phone10(phone)
    if not d:
        raise ValueError("Enter a 10-digit US mobile number.")
    now = time.time()
    a = {"id": mid or "m_" + secrets.token_hex(8), "first": first, "last": last, "email": email, "phone": pretty(d), "plan": plan,
         "since": f"{datetime.fromtimestamp(now, AZ):%B %Y}", "created_at": now, "id_checked_at": id_checked_at, "addresses": [],
         "username": username}
    sign_in = {LOGIN + passwords.key(username): {"id": a["id"], "hash": hashed}} if username else {}
    return a if kv.create({PHONE + d: a["id"], KEY + a["id"]: a, **sign_in}, {INDEX: a["id"]}) else None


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
