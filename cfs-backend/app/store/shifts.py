"""Who support calls ring right now. Separate from the store's POS time clock: it only routes calls.

Someone on the admin list goes on by text ("I'm working") or on the dashboard, and stays on until they
go off or hand off. Taking a number off the admin list takes it off here too. People are rung in the
order they went on.
"""
import time
from typing import Any

from app.store import admins, kv

KEY = "club:shift"


def _load() -> dict[str, Any]:
    return kv.fetch(KEY) or {"on": [], "off": []}


def on_shift() -> list[dict[str, Any]]:
    """The people calls ring, first to be rung first: {"id", "phone", "name", "role", "since"}."""
    listed = {a["phone"]: a for a in admins.all_admins() if admins.can(a, "calls.handle")}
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
