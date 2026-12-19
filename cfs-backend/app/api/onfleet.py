"""Onfleet's webhooks: drivers move orders along from the Onfleet driver app.

Onfleet reaches the public site, which passes the request here unchanged (cfs-frontend
src/app/api/onfleet/webhook/route.ts). Every POST must carry Onfleet's signature
(ONFLEET_WEBHOOK_SECRET); anything else is refused and changes nothing.
"""
import json
import logging

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, PlainTextResponse

from app.channels import delivery, onfleet
from app.store import orders

log = logging.getLogger("nora")

router = APIRouter(prefix="/onfleet")

# Onfleet trigger ids
STARTED, COMPLETED, FAILED, DELETED, ASSIGNED, UNASSIGNED = 0, 3, 4, 8, 9, 10
RANK = {"confirmed": 0, "packed": 1, "out": 2, "delivered": 3, "canceled": 3}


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

    def forward(status: str) -> str | None:
        """Only move forward: a late "started" never undoes "delivered"."""
        return status if RANK[status] > RANK.get(o["status"], 0) else None

    if trigger == STARTED and forward("out"):
        await delivery.move(o["id"], status="out")
    elif trigger == COMPLETED:
        task = (event.get("data") or {}).get("task") or {}
        success = (task.get("completionDetails") or {}).get("success", True)
        if success and forward("delivered"):
            await delivery.move(o["id"], status="delivered")
        elif not success:
            orders.set_onfleet(o["id"], {**(o.get("onfleet") or {}), "error": "The driver marked the delivery failed in Onfleet."})
    elif trigger == FAILED:
        orders.set_onfleet(o["id"], {**(o.get("onfleet") or {}), "error": "The driver marked the delivery failed in Onfleet."})
    elif trigger == ASSIGNED:
        driver = next((d for d in onfleet.drivers() if d["id"] == event.get("workerId")), None)
        if driver and (o.get("driver") or {}).get("id") != driver["id"]:
            await delivery.move(o["id"], driver=driver, set_driver=True)
    elif trigger == UNASSIGNED and o.get("driver"):
        await delivery.move(o["id"], driver=None, set_driver=True)
    elif trigger == DELETED:
        orders.set_onfleet(o["id"], None)
    else:
        return {"ok": True, "applied": False}
    return {"ok": True, "applied": True}
