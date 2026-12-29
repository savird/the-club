"""Onfleet's webhooks: the office assigns drivers in Onfleet, and the order here follows.

Onfleet never moves an order's status. Starting and finishing a delivery take the bag check, the ID check
and the trip report, which only the Val Driver app does. If someone finishes a task in Onfleet, the order
stays where it is and the board says so.

Onfleet reaches the public site, which passes the request here unchanged (cfs-frontend
src/app/api/onfleet/webhook/route.ts). Every POST must carry Onfleet's signature
(ONFLEET_WEBHOOK_SECRET); anything else is refused and changes nothing.
"""
import asyncio
import json
import logging

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, PlainTextResponse

from app.channels import delivery, onfleet, team
from app.store import drivers, orders

log = logging.getLogger("val")

router = APIRouter(prefix="/onfleet")

# Onfleet trigger ids
COMPLETED, FAILED, DELETED, ASSIGNED, UNASSIGNED = 3, 4, 8, 9, 10


@router.get("/webhook")
def webhook_check(check: str = ""):
    """Onfleet confirms a new webhook by sending ?check=... and expecting it back."""
    return PlainTextResponse(check[:200])


@router.post("/webhook")
async def webhook(request: Request):
    raw = await request.body()
    if not onfleet.signature_ok(raw, request.headers.get("x-onfleet-signature", "")):
        return JSONResponse({"message": "Bad signature."}, status_code=401)
    try:
        event = json.loads(raw)
    except ValueError:
        return JSONResponse({"message": "Bad request."}, status_code=400)
    trigger, task_id = event.get("triggerId"), event.get("taskId") or ""
    o = orders.by_task(task_id) if task_id else None
    if not o:
        return {"ok": True, "applied": False}  # not one of ours (or already canceled here)

    def note(text: str) -> None:
        orders.set_onfleet(o["id"], {**(o.get("onfleet") or {}), "error": text})

    if o["status"] in ("delivered", "canceled"):
        return {"ok": True, "applied": False}  # finished here: this is the echo of it
    if trigger in (COMPLETED, FAILED):
        ok = trigger == COMPLETED and (((event.get("data") or {}).get("task") or {}).get("completionDetails") or {}).get("success", True)
        note("Marked delivered in Onfleet, without an ID check. Finish it in the Val Driver app." if ok
             else "The delivery was marked failed in Onfleet. Finish it in the Val Driver app.")
    elif trigger in (ASSIGNED, UNASSIGNED):
        # Webhooks can arrive late or out of order, so ask who has it now
        try:
            wid = await asyncio.to_thread(onfleet.worker_of, task_id)
        except onfleet.OnfleetError as e:
            log.warning("onfleet task %s: %s", task_id, e)
            return JSONResponse({"message": "Couldn't check the task."}, status_code=502)  # Onfleet sends it again
        if wid == drivers.worker((o.get("driver") or {}).get("id")):
            return {"ok": True, "applied": False}
        if o["status"] == "out":
            note("The driver was changed in Onfleet after pickup. The driver who has the bag keeps this order.")
        else:
            driver = drivers.by_worker(wid) if wid else None
            driver = drivers.public(driver) if driver else None
            if wid and not driver:
                note("Assigned in Onfleet to someone who isn't linked to a Val driver. Link them under Drivers, or assign it here.")
                return {"ok": True, "applied": False}
            now = await delivery.move(o["id"], driver=driver, set_driver=True)
            if now:
                await team.tell_drivers(o, now)
            if driver:
                await delivery.send_order(driver["id"])
    elif trigger == DELETED:
        orders.set_onfleet(o["id"], None)
    else:
        return {"ok": True, "applied": False}
    return {"ok": True, "applied": True}
