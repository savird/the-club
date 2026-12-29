"""What staff did by text: who, what, when, and how things stood before and after.

An entry is saved before anything is changed, and a store error is raised, so nothing is ever changed without
a record. An entry left at "started" means it broke off part way. PINs and passwords are never written here.
"""
import secrets
import time
from typing import Any

from app.store import kv

KEY, INDEX = "club:admin:log:", "club:admin:log"


def start(admin: dict[str, Any], what: str, text: str = "", via: str = "text") -> str:
    e = {"id": secrets.token_hex(8), "at": time.time(), "phone": admin["phone"], "name": admin["name"], "role": admin["role"],
         "via": via, "what": what, "text": text[:300], "outcome": "started", "changes": []}
    kv.create({KEY + e["id"]: e}, {INDEX: e["id"]})
    return e["id"]


def _edit(eid: str, edit) -> None:
    def apply(e: dict | None) -> dict | None:
        if e is not None:
            edit(e)
        return e

    kv.change(KEY + eid, apply)


def before(eid: str, target: str, state: Any) -> None:
    _edit(eid, lambda e: e["changes"].append({"target": target, "before": state, "after": None}))


def after(eid: str, state: Any) -> None:
    _edit(eid, lambda e: e["changes"][-1].update(after=state))


def done(eid: str, outcome: str, note: str = "") -> None:
    """outcome: done, asked, refused or failed."""
    _edit(eid, lambda e: e.update(outcome=outcome, note=note[:300], ended=time.time()))


def recent(limit: int = 50) -> list[dict[str, Any]]:
    return [e for e in kv.fetch_all([KEY + i for i in kv.ids(INDEX, limit)]) if e]
