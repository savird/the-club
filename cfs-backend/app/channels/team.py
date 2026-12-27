"""What the Val team does to an order, whether it's done on the dashboard or by text."""
import asyncio
from typing import Any

from app.channels import delivery, onfleet
from app.core import config
from app.store import admins, orders

COMPLIANCE = config.load("compliance.json")

STATUS_ACTION = {
    "confirmed": "orders.reopen",
    "packed": "orders.pack",
    "out": "orders.send_out",
    "delivered": "orders.deliver",
    "canceled": "orders.cancel",
}


class TeamError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status, self.message = status, message


def drivers() -> list[dict]:
    """The delivery team the admin can assign: the Onfleet drivers when Onfleet is connected,
    otherwise a demo roster from the fictional names and fleet."""
    if onfleet.ENABLED:
        return onfleet.drivers()
    first, last, fleet = COMPLIANCE["drivers"]["first"], COMPLIANCE["drivers"]["last"], COMPLIANCE["fleet"]
    out = []
    for i, name in enumerate(first[:6]):
        v = fleet[i % len(fleet)]
        out.append({"id": f"d{i + 1}", "name": f"{name} {last[i]}", "vehicle": f"{v['color']} {v['make']} {v['model']}", "plate": v["plate"]})
    return out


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
    task = delivery.open_task(current)
    if task and set_driver:
        # Onfleet first: if it refuses, nothing changes here either
        try:
            await asyncio.to_thread(onfleet.assign, task, driver["id"] if driver else None)
        except onfleet.OnfleetError as e:
            raise TeamError(502, f"Couldn't assign the driver in Onfleet. {e}")
    o = await delivery.move(oid, status=status, driver=driver, set_driver=set_driver, notify=notify)
    if not o:
        raise TeamError(404, "No such order.")
    if set_driver and driver:
        await delivery.send_order(driver["id"])
    if status == "delivered":
        o = await delivery.close_task(oid, True, "Marked delivered by the Val team.") or o
    if status == "confirmed" and (current.get("onfleet") or {}).get("closed"):  # reopened: its old task is finished
        orders.set_onfleet(oid, None)
        o = await delivery.dispatch(orders.get(oid) or o)
        if o.get("driver") and (again := delivery.open_task(o)):
            try:
                await asyncio.to_thread(onfleet.assign, again, o["driver"]["id"])
            except onfleet.OnfleetError as e:
                o = orders.set_onfleet(oid, {**o["onfleet"], "error": f"Not assigned in Onfleet. {e}"[:200]}) or o
    if task and status == "canceled":
        try:
            await asyncio.to_thread(onfleet.delete_task, task)
            o = orders.set_onfleet(oid, None) or o
        except onfleet.OnfleetError as e:  # e.g. the driver already started it; the team sorts it out in Onfleet
            o = orders.set_onfleet(oid, {**(o.get("onfleet") or {}), "error": f"Couldn't cancel in Onfleet. {e}"}) or o
    return o
