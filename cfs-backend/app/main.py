"""Val's backend: a FastAPI service the shop (cfs-frontend) calls. Run from cfs-backend/:

    .venv/bin/uvicorn main:app --port 8100

Routes live in app/api/, Val herself in app/agent/, texting and calls in app/channels/, and
the shared store (Supabase Postgres, or memory locally) in app/store/.
"""
import asyncio
import hmac
import logging
import os
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from app.agent.turn import run_turn
from app.api import account, admin, calls, cart, chat, data, driver, driver_reset, drivers, guests, live, onfleet, orders, routes, sms, stock, voice
from app.api import ezepay as ezepay_api
from app.channels import sms_bridge
from app.core import quiet_logs
from app.store import admins, discounts, kv

log = logging.getLogger("val")
quiet_logs.start()

if os.getenv("VERCEL"):
    try:
        kv.ready()  # stops here, with a clear reason, if the database hasn't been set up
    except kv.Unavailable as e:
        log.error("%s", e)  # not answering just now: requests say so (503) until it does


@asynccontextmanager
async def lifespan(_app: FastAPI):
    # npm run val-sms sets NORA_SMS_BRIDGE=1: start listening for texts as soon as the service is up.
    if os.getenv("NORA_SMS_BRIDGE") == "1":
        try:
            s = sms_bridge.start(run_turn)
            mode = "DRY RUN (printing, not texting)" if s["dry_run"] else "live"
            who = ", ".join(s["allow"]) or "numbers registered on the website"
            log.warning("Val is listening for texts from %s [%s]", who, mode)
        except Exception as e:
            log.error("SMS bridge did not start: %s", e)
    yield
    sms_bridge.stop()


app = FastAPI(title="Val concierge agent", lifespan=lifespan)


@app.exception_handler(admins.Refused)
async def refused(_request: Request, e: admins.Refused):
    return JSONResponse({"message": e.message}, status_code=e.status)


@app.exception_handler(kv.Unavailable)
async def store_down(_request: Request, e: kv.Unavailable):
    """The store didn't answer. Say so; never carry on as if it were empty."""
    log.error("%s", e)
    return JSONResponse({"message": "Val couldn't reach its records just now. Try again in a moment."}, status_code=503)


# When hosted, only the shop may call Val: it sends NORA_AGENT_SECRET in x-nora-secret.
# Locally the secret is unset and nothing changes. /health stays open for the host's checks.
AGENT_SECRET = os.getenv("NORA_AGENT_SECRET", "")


@app.middleware("http")
async def require_shop_secret(request: Request, call_next):
    if AGENT_SECRET and request.url.path != "/health":
        if not hmac.compare_digest(request.headers.get("x-nora-secret", ""), AGENT_SECRET):
            return JSONResponse({"message": "Not allowed."}, status_code=401)
    if request.url.path != "/health":
        await asyncio.to_thread(discounts.keep_fresh)
    return await call_next(request)


for module in (account, chat, data, cart, guests, calls, orders, sms, admin, onfleet, driver, driver_reset, voice, ezepay_api, drivers, stock, routes):
    app.include_router(module.router)
app.include_router(guests.team)
app.include_router(calls.team)
app.include_router(stock.team)
app.include_router(driver.signin)
app.include_router(live.router)
