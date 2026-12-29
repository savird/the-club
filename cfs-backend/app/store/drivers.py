"""The drivers: who may sign in to the driver app and be given deliveries.

Staff keep this list, on the dashboard (/admin/drivers) or by text; both go through app/channels/team.py.
Only a hash of each password is stored, and it never leaves this file and core/driver_auth.py.

An order keeps its own copy of its driver ({id, name, vehicle, plate}), so past deliveries still say who
drove after a driver is renamed or deleted. That includes orders from before this list, when there were six
made-up drivers, d1 to d6.
"""
import secrets
import time
from typing import Any, Callable

from app.core import passwords
from app.core.passwords import Problem
from app.store import kv
from app.store.admins import phone10

KEY = "club:drivers"

SHOWN = ("id", "name", "username", "phone", "vehicle", "plate", "onfleet", "active", "created_at", "created_by", "password_at")
DETAILS = {"name": 60, "vehicle": 60, "plate": 20, "onfleet": 40}  # and the most characters each may have


def everyone() -> list[dict[str, Any]]:
    """All drivers with their password hashes. A store error is raised, never read as "no drivers"."""
    return kv.fetch(KEY) or []


def shown(d: dict[str, Any]) -> dict[str, Any]:
    """A driver as staff see them: never the password hash."""
    return {k: d.get(k) for k in SHOWN}


def public(d: dict[str, Any]) -> dict[str, Any]:
    """A driver as an order keeps them, and as members and the driver app see them."""
    return {"id": d["id"], "name": d["name"], "vehicle": d["vehicle"] or "Vehicle not set", "plate": d["plate"]}


def active() -> list[dict[str, Any]]:
    """Who can be given a delivery."""
    return [public(d) for d in sorted(everyone(), key=lambda d: d["name"].lower()) if d["active"]]


def find(did: str | None) -> dict[str, Any] | None:
    return next((d for d in everyone() if d["id"] == did), None) if did else None


def by_username(name: str) -> dict[str, Any] | None:
    return next((d for d in everyone() if passwords.key(d["username"]) == passwords.key(name)), None)


def worker(did: str | None) -> str | None:
    """The Onfleet driver this driver is linked to, if any."""
    return (find(did) or {}).get("onfleet") or None


def by_worker(wid: str) -> dict[str, Any] | None:
    return next((d for d in everyone() if d.get("onfleet") == wid and d["active"]), None)


# ---------- changing the list ----------


def _details(given: dict[str, Any]) -> dict[str, Any]:
    out = {}
    for k, v in given.items():
        if k == "username":
            out[k] = passwords.username(v)
        elif k == "phone":
            out[k] = phone10(v or "") or ""
            if (v or "").strip() and not out[k]:
                raise Problem("phone", "Enter a 10-digit US mobile number, or leave it empty.")
        elif k in DETAILS:
            out[k] = " ".join((v or "").split())[:DETAILS[k]]
        else:
            raise TypeError(f"a driver has no {k}")
    if "name" in out and not out["name"]:
        raise Problem("name", "Enter the driver's name.")
    return out


def _free(all_: list[dict], d: dict[str, Any]) -> None:
    for o in all_:
        if o["id"] == d["id"]:
            continue
        if passwords.key(o["username"]) == passwords.key(d["username"]):
            raise Problem("username", "Another driver has that username.", 409)
        if d["onfleet"] and o.get("onfleet") == d["onfleet"]:
            raise Problem("onfleet", f"{o['name']} is already linked to that Onfleet driver.", 409)


def create(*, name: str, username: str, password: str, phone: str = "", vehicle: str = "", plate: str = "", onfleet: str = "",
           by: str = "", did: str | None = None) -> dict[str, Any]:
    now = time.time()
    d = {"id": did or "drv_" + secrets.token_hex(6), "active": True, "created_at": now, "created_by": by, "password_at": now, "v": secrets.token_hex(8),
         **_details({"name": name, "username": username, "phone": phone, "vehicle": vehicle, "plate": plate, "onfleet": onfleet})}
    d["hash"] = passwords.hashed(passwords.check(password, d["username"]))

    def edit(all_: list | None) -> list:
        _free(all_ or [], d)
        return [*(all_ or []), d]

    kv.change(KEY, edit)
    return d


def _change(did: str, edit: Callable[[list, dict], None]) -> dict[str, Any] | None:
    """Change one driver in place. None when there's no such driver."""
    def apply(all_: list | None) -> list | None:
        d = next((x for x in all_ or [] if x["id"] == did), None)
        if not d:
            return None
        edit(all_, d)
        return all_

    return next((d for d in kv.change(KEY, apply) or [] if d["id"] == did), None)


def update(did: str, **changes: Any) -> dict[str, Any] | None:
    new = _details(changes)

    def edit(all_: list, d: dict) -> None:
        d.update(new)
        _free(all_, d)

    return _change(did, edit)


def set_active(did: str, on: bool) -> dict[str, Any] | None:
    """Disabling ends their sign-ins for good: enabled again, they sign in again."""
    return _change(did, lambda _, d: d.update(active=on, v=d["v"] if on else secrets.token_hex(8)))


def set_password(did: str, password: str) -> dict[str, Any] | None:
    """A new password. Every phone signed in with the old one is signed out."""
    d = find(did)
    if not d:
        return None
    new = passwords.hashed(passwords.check(password, d["username"]))
    return _change(did, lambda _, x: x.update(hash=new, password_at=time.time(), v=secrets.token_hex(8)))


def delete(did: str) -> bool:
    found = []

    def edit(all_: list | None) -> list | None:
        found[:] = [d for d in all_ or [] if d["id"] == did]
        return [d for d in all_ if d["id"] != did] if found else None

    kv.change(KEY, edit)
    return bool(found)
