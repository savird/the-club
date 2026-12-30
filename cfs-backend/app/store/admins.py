"""The approved admin numbers: who on the Val team may use staff controls, and what each role may do.

Customers and admins use the same Val number, so this list alone decides who gets admin controls,
by text and on the dashboard. It's read on every admin text and every dashboard request, so removing
a number ends its access right away.

VAL_OWNER_PHONES (comma-separated) names the first owners. They can't be removed on the dashboard, so
the team can't lock itself out; change the setting to remove them.
"""
import os
import re
import secrets
import time
from typing import Any

from app.core import config  # noqa: F401  (loads .env files)
from app.store import kv

KEY = "club:admins"
LOCK = "club:admins:lock"

OWNER, STAFF = "owner", "staff"
ROLES = (OWNER, STAFF)
_team, _owner = frozenset(ROLES), frozenset({OWNER})

# Every staff action and the roles allowed to do it. An action that isn't listed is refused for everyone.
ACTIONS: dict[str, frozenset[str]] = {
    "orders.view": _team,
    "orders.reopen": _team,  # back to confirmed
    "orders.pack": _team,
    "orders.send_out": _team,
    "orders.deliver": _team,
    "orders.cancel": _team,
    "orders.assign_driver": _team,
    "drivers.view": _team,
    "drivers.manage": _team,  # add, change, disable, delete, set a password
    "orders.checkout": _team,  # check out a member's cart for them
    "orders.text_member": _team,
    "trips.view": _team,
    "carts.view": _team,
    "carts.change": _team,
    "calls.view": _team,
    "calls.handle": _team,  # call back, mark handled
    "payments.view": _team,
    "payments.take": _team,
    "payments.update": _team,  # settle, return
    "admins.manage": _owner,
    "clients.create": _owner,  # make a member's account for them, without the photo ID check
    "pilot.settings": _owner,  # order hours and the order cap
    "discounts.settings": _owner,  # discount percentages and promo codes
}


class Refused(Exception):
    """Not signed in (401), or signed in without the role for this (403)."""

    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status, self.message = status, message


def phone10(raw: str) -> str | None:
    """A US number as its 10 digits, or None. Strict, because it decides who is an admin: an email
    handle or a foreign number that happens to contain an admin's digits must not match."""
    raw = (raw or "").strip()
    if not re.fullmatch(r"\+?[\d\s().\-]+", raw):
        return None
    d = re.sub(r"\D", "", raw)
    if len(d) == 11 and d[0] == "1":
        return d[1:]
    return d if len(d) == 10 and not raw.startswith("+") else None


def _setting_owners() -> list[dict[str, Any]]:
    phones = [phone10(p) for p in os.getenv("VAL_OWNER_PHONES", "").split(",")]
    return [{"id": "setting", "phone": p, "name": "Owner", "role": OWNER, "fixed": True} for p in dict.fromkeys(phones) if p]


def all_admins(strict: bool = False) -> list[dict[str, Any]]:
    """Everyone on the list. If the store can't be read, only the setting's owners are left (never more
    people), or with strict the error is raised."""
    fixed = _setting_owners()
    phones = {a["phone"] for a in fixed}
    return fixed + [a for a in ((kv.fetch if strict else kv.get)(KEY) or []) if a["phone"] not in phones]


def get(phone: str, strict: bool = False) -> dict[str, Any] | None:
    """The admin with this number, or None: {"id", "phone" (10 digits), "name", "role"}."""
    d = phone10(phone)
    return next((a for a in all_admins(strict) if a["phone"] == d), None) if d else None


def can(admin: dict[str, Any] | None, action: str) -> bool:
    return bool(admin) and admin.get("role") in ACTIONS.get(action, frozenset())


def check(admin: dict[str, Any] | None, action: str) -> None:
    """Raise Refused unless this admin's role allows the action."""
    if not admin:
        raise Refused(401, "Sign in as an admin.")
    if not can(admin, action):
        raise Refused(403, "Your role can't do that. Ask an owner.")


def allowed_actions(admin: dict[str, Any]) -> list[str]:
    return [a for a in ACTIONS if can(admin, a)]


# --- changing the list: reads and writes raise on a store error, so a removal never looks done when it isn't ---


def _change(edit) -> Any:
    for _ in range(20):
        if kv.claim(LOCK, 10):
            break
        time.sleep(0.1)
    else:
        raise ValueError("Someone else is changing the list. Try again.")
    try:
        saved = kv.fetch(KEY) or []
        out = edit(saved)
        kv.save(KEY, saved)
        return out
    finally:
        kv.delete(LOCK)


def _role(role: str) -> str:
    if role not in ROLES:
        raise ValueError("Pick a role: owner or staff.")
    return role


def _not_fixed(d: str) -> None:
    if any(a["phone"] == d for a in _setting_owners()):
        raise ValueError("This owner is set in VAL_OWNER_PHONES. Change it there.")


def add(phone: str, name: str, role: str, by: str) -> dict[str, Any]:
    d = phone10(phone)
    if not d:
        raise ValueError("Enter a 10-digit US mobile number.")
    if not name.strip():
        raise ValueError("Enter a name.")
    _role(role)
    _not_fixed(d)

    def edit(saved: list) -> dict:
        if any(a["phone"] == d for a in saved):
            raise ValueError("That number is already on the list.")
        # the id ties sign-ins to this entry: a number removed and added again has to sign in again
        a = {"id": secrets.token_hex(8), "phone": d, "name": name.strip()[:60], "role": role, "added_at": time.time(), "added_by": by}
        saved.append(a)
        return a

    return _change(edit)


def _keep_an_owner(rest: list[dict]) -> None:
    if not _setting_owners() and not any(a["role"] == OWNER for a in rest):
        raise ValueError("Val needs at least one owner. Add another owner first.")


def set_role(phone: str, role: str) -> dict[str, Any]:
    d = phone10(phone)
    _role(role)
    _not_fixed(d or "")

    def edit(saved: list) -> dict:
        a = next((x for x in saved if x["phone"] == d), None)
        if not a:
            raise ValueError("That number isn't on the list.")
        a["role"] = role
        _keep_an_owner(saved)
        return a

    return _change(edit)


def remove(phone: str) -> None:
    """Ends this number's admin texts and signs it out of the dashboard, both from its next request."""
    d = phone10(phone)
    _not_fixed(d or "")

    def edit(saved: list) -> None:
        keep = [a for a in saved if a["phone"] != d]
        if len(keep) == len(saved):
            raise ValueError("That number isn't on the list.")
        _keep_an_owner(keep)
        saved[:] = keep

    _change(edit)
