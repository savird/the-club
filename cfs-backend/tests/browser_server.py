"""The backend for the browser tests, with two switches a test needs: run a cart code out, and sell an item out.

    env -i PATH="$PATH" HOME="$HOME" .venv/bin/python -m tests.browser_server 8241 http://localhost:3241 8941

Add "off" at the end for no stock source, as the live site is until one is turned on.
Made-up settings, the in-memory store, dry-run texting, and tests/fake_phone.py for calls. Nobody is rung.
"""
import os
import sys
import threading

port, site, phone = int(sys.argv[1]), sys.argv[2], sys.argv[3]
import tests  # noqa: E402,F401  (clears every real setting)

from app.core import config  # noqa: E402

# texting won't start without a key: a made-up one, and an address where nothing answers. Set before the app loads.
os.environ["ANTHROPIC_BASE_URL"] = "http://127.0.0.1:9"
config.API_KEY = "made-up"
from tests.test_calls import FAKE  # noqa: E402

os.environ.update(FAKE, CALL_API_BASE=f"http://127.0.0.1:{phone}", CALL_CALLBACK_BASE=site,
                  STOCK_SOURCE=sys.argv[4] if len(sys.argv) > 4 else "catalog",
                  VAL_OWNER_PHONES=",".join(f"+160255501{n:02d}" for n in range(1, 10)))

import uvicorn  # noqa: E402

from app.agent import shop  # noqa: E402
from app.api import verify as id_api  # noqa: E402
from app.main import app  # noqa: E402
from app.stock import service  # noqa: E402
from app.store import cart_codes, kv  # noqa: E402
from tests import fake_phone  # noqa: E402

assert not kv.SHARED


@app.post("/test/expire/{code}")
def expire(code: str):
    c = kv.fetch(cart_codes.CODE + code)
    c["expires"] = 1
    kv.save(cart_codes.CODE + code, c, 600)
    kv.save(cart_codes.OF + c["cart"], {"code": code, "expires": 1}, 600)
    return {"ok": True}


@app.post("/test/stock/{pid}/{state}")
def sell_out(pid: str, state: str):
    shop.BY_ID[pid]["in_stock"] = state == "in"
    return {"ok": True}


@app.post("/test/left/{pid}/{n}")
def leave(pid: str, n: int):
    shop.BY_ID[pid]["left"] = n
    return {"ok": True}


@app.post("/test/age-switches")
def age_switches():
    kv.change(service.MANUAL, lambda all_: {k: {**v, "at": v["at"] - service.MANUAL_IN_S} for k, v in (all_ or {}).items()})
    return {"ok": True}


async def read_id(req):
    """Stands in for reading a real card: a photo of the front alone is refused, with the back it passes."""
    ok = bool(req.back)
    return {"ok": ok, "problems": [] if ok else ["Add a photo of the back of your ID."], "fields": {}}


id_api.verify_document = read_id


if __name__ == "__main__":
    calls = fake_phone.serve(int(phone), fake_phone.Phone(pause=0.4))
    threading.Thread(target=calls.serve_forever, daemon=True).start()
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="warning")
