"""Every attempt to reach a person by phone, for the admin's call queue (shared through kv).

A call is logged when it's placed ("Speak to someone", Val, a call-back) or when someone dials
Val's number. The phone service then reports what happened, in this order:
  calling      handed to the phone service
  ringing      the caller's phone is ringing
  answered     the caller is on the line; the representative's phone is ringing
and it ends as one of:
  connected    the representative pressed 1 and the two were joined
  missed       the caller was on the line but no representative took it
  unanswered   the caller didn't pick up Val's call
  failed       the call couldn't be placed
  requested    no call was placed: they asked to be called back
The admin marks a missed call handled (resolved) once they've followed up.
"""
import secrets
import time
from typing import Any

from app.store import kv

KEY = "club:calls"
MAX = 200
TTL_S = 60 * 60 * 24 * 30
FINAL = {"connected", "missed", "unanswered", "failed", "requested"}
STEP = {"calling": 0, "ringing": 1, "answered": 2}


def all_calls() -> list[dict[str, Any]]:
    return kv.get(KEY) or []


def get(cid: str) -> dict[str, Any] | None:
    return next((c for c in all_calls() if c["id"] == cid), None)


def add(*, member: str | None, phone: str, via: str, provider: str, status: str = "calling", guest: str | None = None) -> dict[str, Any]:
    """`key` goes in the addresses the phone service reports to, so only it can say how a call went."""
    now = time.time()
    call = {
        "id": secrets.token_hex(8), "key": secrets.token_hex(12), "at": now, "member": member, "guest": guest, "phone": phone,
        "via": via, "provider": provider, "status": status, "resolved": False, "updated": now,
    }
    with kv.lock(KEY):
        kv.put(KEY, [call, *all_calls()][:MAX], TTL_S)
    return call


def update(cid: str, **fields: Any) -> dict[str, Any] | None:
    """Change one call. Its status only moves forward, and an outcome is never replaced: reports can
    arrive late, and the caller's leg ends as "completed" however the call went."""
    with kv.lock(KEY):
        calls = all_calls()
        c = next((c for c in calls if c["id"] == cid), None)
        if not c:
            return None
        new = fields.get("status")
        if new and (c["status"] in FINAL or (new not in FINAL and STEP[new] < STEP.get(c["status"], 0))):
            fields.pop("status")
        c.update({k: v for k, v in fields.items() if v is not None}, updated=time.time())
        kv.put(KEY, calls, TTL_S)
        return c
