"""What the Val team does to orders and drivers, whether it's done on the dashboard or by text.

`admin` is always their entry in the approved list (store/admins.py). Each function checks that their role
allows it, and raises admins.Refused, or TeamError with words for the person asking.
"""
import asyncio
from typing import Any, Callable

from app.channels import delivery, driver_push, onfleet
from app.core import passwords
from app.store import admins, live, orders
from app.store import drivers as driver_list

STATUS_ACTION = {
    "confirmed": "orders.reopen",
    "packed": "orders.pack",
    "out": "orders.send_out",
    "delivered": "orders.deliver",
    "canceled": "orders.cancel",
}


class TeamError(Exception):
    def __init__(self, status: int, message: str, field: str | None = None):
        super().__init__(message)
        self.status, self.message, self.field = status, message, field  # field: which box on a form it's about


def drivers() -> list[dict]:
    """Who can be given a delivery: every driver staff have added and not disabled."""
    return driver_list.active()


async def tell_drivers(was: dict[str, Any], o: dict[str, Any]) -> None:
    """The team moved an order: alert the driver who lost it, the one who got it, or everyone who could take it."""
    before, after = (was.get("driver") or {}).get("id"), (o.get("driver") or {}).get("id")
    if before and (before != after or (o["status"] == "canceled" and was["status"] != "canceled")):
        await asyncio.to_thread(driver_push.gone, before, o["id"])
    if after and before != after and o["status"] in ("confirmed", "packed", "out"):
        await asyncio.to_thread(driver_push.given, after, o["id"])
    if before and not after:
        await asyncio.to_thread(driver_push.offer, o, before)


async def change_order(admin: dict[str, Any], oid: str, *, status: str | None = None, driver_id: str | None = None,
                       set_driver: bool = False, notify: bool = True) -> dict[str, Any]:
    """Move a delivery along (confirmed, packed, out, delivered, or canceled) and assign its driver.
    Val texts the member about each step unless notify is off. Raises Refused or TeamError."""
    if status:
        admins.check(admin, STATUS_ACTION[status])
    if set_driver or not status:
        admins.check(admin, "orders.assign_driver")
    driver = None
    if set_driver and driver_id is not None:
        driver = next((d for d in drivers() if d["id"] == driver_id), None)
        if driver is None:
            raise TeamError(400, "Unknown driver.")
    current = orders.get(oid)
    if not current:
        raise TeamError(404, "No such order.")
    if not orders.payable(current) and ((status and status not in ("confirmed", "canceled")) or (set_driver and driver_id)):
        raise TeamError(409, "Awaiting the eZePay payment. The delivery starts once it's paid.")
    if (status or current["status"]) == "out" and not (driver if set_driver else current.get("driver")):
        # the member's tracking page and text name who is coming
        raise TeamError(409, "Assign a driver first.")
    if status == "out" and current["status"] != "out" and not set_driver and not any(d["id"] == current["driver"]["id"] for d in drivers()):
        raise TeamError(409, f"{current['driver']['name']} can't take deliveries now. Assign someone else first.")
    task = delivery.open_task(current)
    if task and set_driver:
        # Onfleet first: if it refuses, nothing changes here either
        try:
            await asyncio.to_thread(onfleet.assign, task, driver_list.worker(driver["id"]) if driver else None)
        except onfleet.OnfleetError as e:
            raise TeamError(502, f"Couldn't assign the driver in Onfleet. {e}")
    o = await delivery.move(oid, status=status, driver=driver, set_driver=set_driver, notify=notify)
    if not o:
        raise TeamError(404, "No such order.")
    await tell_drivers(current, o)
    if set_driver and driver:
        await delivery.send_order(driver["id"])
    if status == "delivered":
        o = await delivery.close_task(oid, True, "Marked delivered by the Val team.") or o
    if status == "confirmed" and (current.get("onfleet") or {}).get("closed"):  # reopened: its old task is finished
        orders.set_onfleet(oid, None)
        o = await delivery.dispatch(orders.get(oid) or o)
        if o.get("driver") and (again := delivery.open_task(o)):
            try:
                await asyncio.to_thread(onfleet.assign, again, driver_list.worker(o["driver"]["id"]))
            except onfleet.OnfleetError as e:
                o = orders.set_onfleet(oid, {**o["onfleet"], "error": f"Not assigned in Onfleet. {e}"[:200]}) or o
    if task and status == "canceled":
        try:
            await asyncio.to_thread(onfleet.delete_task, task)
            o = orders.set_onfleet(oid, None) or o
        except onfleet.OnfleetError as e:  # e.g. the driver already started it; the team sorts it out in Onfleet
            o = orders.set_onfleet(oid, {**(o.get("onfleet") or {}), "error": f"Couldn't cancel in Onfleet. {e}"}) or o
    return o


# ---------- drivers ----------
#
# A password goes in and never comes out: nothing here returns one, or its hash. Disabling, deleting or
# setting a password takes effect on the driver's next request (core/driver_auth.py).


def list_drivers(admin: dict[str, Any]) -> list[dict[str, Any]]:
    """Every driver, disabled ones too, by name."""
    admins.check(admin, "drivers.view")
    return [driver_list.shown(d) for d in sorted(driver_list.everyone(), key=lambda d: d["name"].lower())]


async def _save(admin: dict[str, Any], change: Callable[..., dict | None], *args: Any, **kw: Any) -> dict[str, Any]:
    admins.check(admin, "drivers.manage")
    try:
        d = await asyncio.to_thread(change, *args, **kw)
    except passwords.Problem as e:
        raise TeamError(e.status, e.message, e.field) from None
    if not d:
        raise TeamError(404, "That driver isn't on the list any more.")
    return d


def _unfinished(did: str) -> list[dict[str, Any]]:
    return [o for o in orders.all_orders() if (o.get("driver") or {}).get("id") == did and o["status"] in ("confirmed", "packed", "out")]


async def _let_go(did: str) -> dict[str, list[str]]:
    """This driver is off the road. Orders they hadn't picked up go back to be assigned. One already on its way
    keeps their name, since they have the bag, until the team gives it to someone else."""
    released, still_out = [], []
    for o in _unfinished(did):
        if o["status"] == "out":
            still_out.append(o["id"])
        else:
            if task := delivery.open_task(o):
                try:
                    await asyncio.to_thread(onfleet.assign, task, None)
                except onfleet.OnfleetError as e:
                    orders.set_onfleet(o["id"], {**o["onfleet"], "error": f"Still assigned in Onfleet. {e}"[:200]})
            await delivery.move(o["id"], driver=None, set_driver=True)
            released.append(o["id"])
        live.tell(o["id"])  # an open conversation closes now
    return {"released": released, "still_out": still_out}


async def create_driver(admin: dict[str, Any], *, name: str, username: str, password: str, phone: str = "", vehicle: str = "", plate: str = "",
                        onfleet_id: str = "") -> dict[str, Any]:
    """Add a driver. They can sign in to the driver app and be assigned orders right away."""
    return driver_list.shown(await _save(admin, driver_list.create, name=name, username=username, password=password, phone=phone, vehicle=vehicle,
                                         plate=plate, onfleet=onfleet_id, by=(admin or {}).get("phone", "")))


async def update_driver(admin: dict[str, Any], driver_id: str, **changes: Any) -> dict[str, Any]:
    """Change any of name, username, phone, vehicle, plate and onfleet_id. Their unfinished orders follow."""
    if "onfleet_id" in changes:
        changes["onfleet"] = changes.pop("onfleet_id")
    d = await _save(admin, driver_list.update, driver_id, **changes)
    for o in _unfinished(driver_id):
        if o["driver"] != driver_list.public(d):
            orders.update(o["id"], driver=driver_list.public(d), set_driver=True)
    return driver_list.shown(d)


async def set_driver_active(admin: dict[str, Any], driver_id: str, active: bool) -> dict[str, Any]:
    """Disable a driver (signed out at once, not assignable) or enable them again. Disabling also says which
    orders were `released` to be assigned again and which are `still_out` with them."""
    d = await _save(admin, driver_list.set_active, driver_id, active)
    return {**driver_list.shown(d), **({"released": [], "still_out": []} if active else await _let_go(driver_id))}


async def set_driver_password(admin: dict[str, Any], driver_id: str, password: str) -> dict[str, Any]:
    """Set a new password. Every phone they were signed in on is signed out."""
    d = await _save(admin, driver_list.set_password, driver_id, password)
    for o in _unfinished(driver_id):
        live.tell(o["id"])
    return driver_list.shown(d)


async def delete_driver(admin: dict[str, Any], driver_id: str) -> dict[str, list[str]]:
    """Take a driver off the list. Refused while they have an order out. Past orders keep their name."""
    admins.check(admin, "drivers.manage")
    if out := [o["id"] for o in _unfinished(driver_id) if o["status"] == "out"]:
        raise TeamError(409, f"They have {' and '.join(out)} out for delivery. Give it to another driver first, or disable them instead.")
    if not await asyncio.to_thread(driver_list.delete, driver_id):
        raise TeamError(404, "That driver isn't on the list any more.")
    return await _let_go(driver_id)
