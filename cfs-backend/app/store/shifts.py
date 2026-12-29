"""Who support calls ring right now. Separate from the store's POS time clock: it only routes calls.

Someone on the admin list goes on by text ("I'm working") or on the dashboard, and stays on until they
go off or hand off. Taking a number off the admin list takes it off here too. People are rung in the
order they went on.

An owner can also add numbers that only take calls ("others"): they can't sign in or text Val "admin".
REP_CALL_TO is the usual support number: it rings when nobody is on, unless it was turned off.
"""
import os
import secrets
import time
from typing import Any

from app.store import admins, kv

KEY = "club:shift"


def _load() -> dict[str, Any]:
    return kv.fetch(KEY) or {"on": [], "off": []}


def usual() -> str | None:
    """The usual support number, as 10 digits."""
    return admins.phone10(os.getenv("REP_CALL_TO", ""))


def people() -> dict[str, dict[str, Any]]:
    """Everyone support calls could ring, by number: the team, the numbers that only take calls, and the usual number."""
    out = {a["phone"]: a for a in admins.all_admins() if admins.can(a, "calls.handle")}
    for p in _load().get("others", []):
        out.setdefault(p["phone"], {**p, "calls_only": True})
    if u := usual():
        out.setdefault(u, {"id": "usual", "phone": u, "name": "Usual support number"})
    return out


def add_other(phone: str, name: str, by: str) -> dict[str, Any]:
    """Add a number that only takes calls. It doesn't ring until it's put on."""
    d, name = admins.phone10(phone), name.strip()[:60]
    if not d:
        raise ValueError("Enter a 10-digit US phone number.")
    if not name:
        raise ValueError("Enter a name.")
    if d in {admins.phone10(os.getenv(k, "")) for k in ("TELNYX_FROM_NUMBER", "TWILIO_FROM_NUMBER", "SENDBLUE_FROM_NUMBER")}:
        raise ValueError("That's Val's own number, so it can't take calls.")
    p = {"id": secrets.token_hex(8), "phone": d, "name": name, "added_at": time.time(), "added_by": by}
    listed = {a["phone"] for a in admins.all_admins(strict=True)}

    def edit(s: dict | None) -> dict:
        s = s or {"on": [], "off": []}
        others = s.setdefault("others", [])
        if d in listed or any(o["phone"] == d for o in others):
            raise ValueError("That number is already on the list.")
        if len(others) >= 30:
            raise ValueError("That's the most numbers it can hold. Remove one first.")
        others.append(p)
        return s

    kv.change(KEY, edit)
    return p


def remove_other(phone: str) -> None:
    d = admins.phone10(phone)

    def edit(s: dict | None) -> dict:
        s = s or {"on": [], "off": []}
        if not any(o["phone"] == d for o in s.get("others", [])):
            raise ValueError("That number isn't on the list.")
        s["others"] = _without(s["others"], d)
        return s

    kv.change(KEY, edit)


def on_shift() -> list[dict[str, Any]]:
    """The people calls ring, first to be rung first: {"id", "phone", "name", "since"}."""
    listed = people()
    return [{**listed[p["phone"]], "since": p["since"]} for p in _load()["on"]
            if p["phone"] in listed and listed[p["phone"]]["id"] == p["id"]]


def is_on(admin: dict[str, Any]) -> bool:
    return any(p["phone"] == admin["phone"] for p in on_shift())


def went_off(phone10: str | None) -> bool:
    """They turned their calls off, so nothing should ring them, not even as the usual support number."""
    return phone10 in _load()["off"]


def _without(people: list[dict], phone: str) -> list[dict]:
    return [p for p in people if p["phone"] != phone]


def change(*, on: dict[str, Any] | None = None, off: dict[str, Any] | None = None) -> None:
    """Put `on` on, take `off` off, or both at once (a hand-off: the replacement takes their place)."""
    entry = {"phone": on["phone"], "id": on["id"], "since": time.time()} if on else None

    def edit(s: dict | None) -> dict:
        s = s or {"on": [], "off": []}
        at = next((i for i, p in enumerate(s["on"]) if off and p["phone"] == off["phone"]), None)
        if off:
            s["on"] = _without(s["on"], off["phone"])
            s["off"] = [*(p for p in s["off"] if p != off["phone"]), off["phone"]][-50:]
        if entry:
            s["off"] = [p for p in s["off"] if p != on["phone"]]
            if not any(p["phone"] == on["phone"] for p in s["on"]):
                s["on"].insert(len(s["on"]) if at is None else at, entry)
        return s

    kv.change(KEY, edit)
