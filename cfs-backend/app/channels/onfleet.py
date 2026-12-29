"""Onfleet: the office's view of deliveries. Drivers work in the Val Driver app, never in Onfleet's.

When ONFLEET_API_KEY is set:
  - each placed order becomes an Onfleet task (the destination, the member, what to check at the door),
  - a Val driver can be linked to an Onfleet driver (/admin/drivers), and assigning one here assigns the
    task there. A driver with no link works the same, and their tasks stay unassigned in Onfleet,
  - a delivery finished in the Val Driver app is finished in Onfleet, and a driver's stops are kept in
    the same order in both,
  - assigning a driver in Onfleet assigns them here too, through its webhooks (see app/api/onfleet.py).
    Onfleet can't start or finish an order here: that takes the driver app's bag and ID checks.
Without the key, nothing here runs. The drivers themselves are ours either way (app/store/drivers.py).

Onfleet never texts our members: every recipient has skipSMSNotifications, because Val does the
texting. With ONFLEET_TEST_MODE on (the default), recipients also get a fake 555 number instead of
the member's real one, so test tasks never carry real numbers.
"""
import base64
import hashlib
import hmac
import json
import logging
import os
import re
import time
import urllib.error
import urllib.request
from typing import Any

from app.core import config, stops
from app.store import kv

log = logging.getLogger("val")

API = "https://onfleet.com/api/v2"
KEY = os.getenv("ONFLEET_API_KEY", "")
WEBHOOK_SECRET = os.getenv("ONFLEET_WEBHOOK_SECRET", "")
TEST_MODE = os.getenv("ONFLEET_TEST_MODE", "1") != "0"
ENABLED = bool(KEY)


class OnfleetError(Exception):
    def __init__(self, message: str, status: int = 0):
        super().__init__(message)
        self.status = status


def _call(method: str, path: str, body: dict | None = None) -> Any:
    req = urllib.request.Request(
        f"{API}{path}",
        data=json.dumps(body).encode() if body is not None else None,
        method=method,
        headers={
            "Authorization": "Basic " + base64.b64encode(f"{KEY}:".encode()).decode(),
            "Content-Type": "application/json",
            "User-Agent": "club-backend",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            raw = r.read()
    except urllib.error.HTTPError as e:
        try:
            msg = json.loads(e.read()).get("message", {})
            if isinstance(msg, dict):  # {"message": "...", "cause": "..." or {...}}
                cause = msg.get("cause")
                msg = " ".join(str(p) for p in (msg.get("message"), json.dumps(cause) if isinstance(cause, (dict, list)) else cause) if p)
        except Exception:
            msg = ""
        raise OnfleetError(f"Onfleet said {e.code}{': ' + str(msg) if msg else ''}", e.code) from None
    except (urllib.error.URLError, TimeoutError) as e:
        raise OnfleetError(f"Couldn't reach Onfleet ({e}).") from None
    return json.loads(raw) if raw else None


# ------------------------------------------------------------------ drivers

_drivers: dict[str, Any] = {"at": 0.0, "list": []}
LAST_DRIVERS = "club:onfleet:drivers"  # the last good list, for a new server that starts while Onfleet is down
_org: dict[str, str] = {}


def drivers() -> list[dict]:
    """The organization's Onfleet drivers, to link ours to. Cached for a minute; the last good list if Onfleet is down."""
    if time.time() - _drivers["at"] < 60:
        return _drivers["list"]
    try:
        workers = _call("GET", "/workers?filter=id,name,vehicle")
    except OnfleetError as e:
        log.warning("onfleet drivers: %s", e)
        return _drivers["list"] or kv.get(LAST_DRIVERS) or []
    out = []
    for w in sorted(workers, key=lambda w: w.get("name", "")):
        v = w.get("vehicle") or {}
        out.append({
            "id": w["id"],
            "name": w.get("name", ""),
            "vehicle": " ".join(p for p in (v.get("color"), v.get("description")) if p) or "Vehicle not set",
            "plate": v.get("licensePlate") or "",
        })
    if out != _drivers["list"]:
        kv.put(LAST_DRIVERS, out)
    _drivers.update(at=time.time(), list=out)
    return out


def _org_id() -> str:
    if "id" not in _org:
        _org["id"] = _call("GET", "/organization")["id"]
    return _org["id"]


# ------------------------------------------------------------------ tasks

def _address(line: str) -> dict:
    """"418 Ocotillo Lane, Suite 2, Phoenix, AZ 85018" as Onfleet's address fields (needed with fixed coordinates)."""
    parts = [p.strip() for p in line.split(",") if p.strip()]
    if len(parts) < 3:
        return {"unparsed": line or "Phoenix, AZ"}
    street = re.match(r"(\d+[A-Za-z]?)\s+(.*)", parts[0])
    region = re.match(r"([A-Za-z]{2})\s*(\d{5})?", parts[-1])
    out = {
        "number": street[1] if street else "",
        "street": street[2] if street else parts[0],
        "city": parts[-2],
        "state": region[1].upper() if region else parts[-1],
        "postalCode": (region[2] or "") if region else "",
        "country": "United States",
    }
    if len(parts) > 3:
        out["apartment"] = ", ".join(parts[1:-2])
    return out


def _recipient(order: dict, member: dict | None) -> dict:
    name = " ".join(p for p in ((member or {}).get("first"), (member or {}).get("last")) if p) or "Val member"
    phone = (member or {}).get("phone", "")
    if TEST_MODE or not phone:
        # a fake number per order, so test tasks never hold a real one
        phone = f"+1602555{int(''.join(c for c in order['id'] if c.isdigit()) or 0) % 10000:04d}"
        name += " (test)"
    return {"name": name, "phone": phone, "skipSMSNotifications": True}


def task_body(order: dict, member: dict | None, items: list[str]) -> dict:
    loc = order.get("address_at")
    line = order.get("address_line") or ""
    # With our own coordinates, Onfleet wants the address in fields; otherwise it geocodes the line itself.
    destination: dict[str, Any] = {"address": _address(line) if loc else {"unparsed": line or "Phoenix, AZ"}}
    if loc:
        destination["location"] = loc
    when = " ".join(p for p in (order.get("day"), order.get("slot")) if p)
    notes = (
        f"{'TEST ' if TEST_MODE else ''}Val order {order['id']}"
        + (f", deliver {when}" if when else "")
        + f". {len(items)} line{'s' if len(items) != 1 else ''}: {'; '.join(items)}."
        " Check ID at the door: 21+ only, name must match the order."
    )
    # Onfleet refuses a time that has already passed
    opens, closes = (int(t * 1000) for t in stops.window(order) or (0, 0))
    now = time.time() * 1000 + 60_000
    times = {**({"completeAfter": opens} if opens > now else {}), **({"completeBefore": closes} if closes > now else {})}
    return {
        **times,
        "destination": destination,
        "recipients": [_recipient(order, member)],
        "notes": notes[:9900],
        "metadata": [{"name": "clubOrder", "type": "string", "value": order["id"], "visibility": ["api"]}],
    }


def create_task(order: dict, member: dict | None, items: list[str]) -> dict:
    t = _call("POST", "/tasks", task_body(order, member, items))
    return {"task": t["id"], "short": t.get("shortId"), "tracking": t.get("trackingURL")}


def assign(task_id: str, worker_id: str | None) -> None:
    """Assign the task to a driver, or back to the unassigned pool (worker_id None)."""
    container = {"type": "WORKER", "worker": worker_id} if worker_id else {"type": "ORGANIZATION", "organization": _org_id()}
    _call("PUT", f"/tasks/{task_id}", {"container": container})


def worker_of(task_id: str) -> str | None:
    """Who has the task right now, or None."""
    return _call("GET", f"/tasks/{task_id}").get("worker")


def set_order(worker_id: str, task_ids: list[str]) -> None:
    """Put these tasks first in the driver's list, in this order. Anything else they have stays, after them."""
    _call("PUT", f"/containers/workers/{worker_id}", {"tasks": [0, *task_ids]})


def finish(task_id: str, success: bool, notes: str) -> str:
    """Close a task: "completed", or "removed". Onfleet only completes a task whose driver is on duty in
    Onfleet's own app, which ours don't use. Then the task is deleted, so it isn't left open; the order here
    has the record."""
    try:
        _call("POST", f"/tasks/{task_id}/complete", {"completionDetails": {"success": success, "notes": notes}})
        return "completed"
    except OnfleetError as e:
        if e.status != 412:
            raise
    delete_task(task_id)
    return "removed"


def delete_task(task_id: str) -> None:
    _call("DELETE", f"/tasks/{task_id}")


# ------------------------------------------------------------------ webhooks

def signature_ok(raw: bytes, signature: str) -> bool:
    """Onfleet signs each webhook: hex HMAC-SHA512 of the raw body, keyed with the hex-decoded secret."""
    if not WEBHOOK_SECRET or not signature:
        return False
    try:
        key = bytes.fromhex(WEBHOOK_SECRET)
    except ValueError:
        return False
    want = hmac.new(key, raw, hashlib.sha512).hexdigest()
    return hmac.compare_digest(want, signature.strip().lower())
