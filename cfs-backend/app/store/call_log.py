"""Every attempt to reach a person by phone, for the admin's call queue (shared through kv).

A call is logged when it's placed ("Speak to someone", Nora, a call-back) or when someone dials
the club's number. The phone service then reports what happened:
  ringing      placed, waiting for an answer
  connected    the member got through to the representative
  missed       the member was on the line but the representative didn't pick up
  unanswered   the member didn't pick up the club's call
  failed       the call couldn't be placed
The admin marks a missed call handled (resolved) once they've followed up.
"""
import secrets
import time
from typing import Any

from app.store import kv

KEY = "club:calls"
MAX = 200
TTL_S = 60 * 60 * 24 * 30
FINAL = {"connected", "missed", "unanswered", "failed"}


def all_calls() -> list[dict[str, Any]]:
    return kv.get(KEY) or []


def add(*, member: str | None, phone: str, via: str, provider: str, status: str = "ringing", call_id: str = "") -> str:
    calls = all_calls()
    cid = call_id or secrets.token_hex(6)
    calls.insert(0, {
        "id": cid, "at": time.time(), "member": member, "phone": phone, "via": via,
        "provider": provider, "status": status, "resolved": False, "updated": time.time(),
    })
    kv.put(KEY, calls[:MAX], TTL_S)
    return cid


def update(cid: str, **fields: Any) -> dict[str, Any] | None:
    """Change one call. A final outcome ("connected", "missed"...) isn't overwritten by a later,
    vaguer report (the leg's own "completed" after the representative's leg already said missed)."""
    calls = all_calls()
    c = next((c for c in calls if c["id"] == cid), None)
    if not c:
        return None
    new = fields.get("status")
    if new and c["status"] in FINAL and new not in FINAL:
        fields.pop("status")
    if new == "unanswered" and c["status"] in ("connected", "missed"):
        fields.pop("status", None)
    c.update({k: v for k, v in fields.items() if v is not None}, updated=time.time())
    kv.put(KEY, calls, TTL_S)
    return c
