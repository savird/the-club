"""Alerts on a driver's phone while the web driver page (/driver) isn't on screen: a new offer, an order the team
gave them or took back, a message from the member. The iOS app makes its own.

A push goes through the browser maker's servers (Google, Apple, Mozilla, Microsoft), so it carries nothing: it only
wakes the page's worker (public/driver/sw.js), which asks this backend what happened, signed in as the driver.
Alerts are kept only while a driver is online, and never hold up or fail the order they're about.
"""
import base64
import json
import logging
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from typing import Any
from urllib.parse import urlsplit

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature

from app.store import drivers, kv, orders, pilot_rules

log = logging.getLogger("val.driver_push")

OF = "club:driver-push:"  # + driver id: {"phones": {address: [alert]}}, while they're online
KEY = "club:driver-push-key"  # this site's own signing key, made the first time it's needed
LASTS_S = 60 * 60 * 12  # as long as their sign-in
WORTH_S = 300  # an alert that couldn't be delivered by then is dropped
PHONES = 4  # per driver, newest kept
CONTACT = "https://val.club"  # push services want to know whose site this is
# Only these are ever called: the address comes from the page.
SERVICES = ("fcm.googleapis.com", ".push.apple.com", ".push.services.mozilla.com", ".notify.windows.com")


def allowed(address: str) -> bool:
    try:
        u = urlsplit(address)
        port = u.port
    except ValueError:
        return False
    host = u.hostname or ""
    return u.scheme == "https" and port in (None, 443) and not u.username and any(host.endswith(s) if s[0] == "." else host == s for s in SERVICES)


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def _key() -> ec.EllipticCurvePrivateKey:
    def make(saved: str | None) -> str | None:
        if saved:
            return None
        return ec.generate_private_key(ec.SECP256R1()).private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()

    key = serialization.load_pem_private_key((kv.fetch(KEY) or kv.change(KEY, make)).encode(), None)
    assert isinstance(key, ec.EllipticCurvePrivateKey)
    return key


def _public(key: ec.EllipticCurvePrivateKey) -> str:
    return _b64(key.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint))


def public_key() -> str:
    """What the page needs to ask the browser for an address."""
    return _public(_key())


def _signed(key: ec.EllipticCurvePrivateKey, address: str) -> str:
    """Says to the push service that this is Val (VAPID, RFC 8292)."""
    u = urlsplit(address)
    said = ".".join(_b64(json.dumps(part).encode()) for part in (
        {"typ": "JWT", "alg": "ES256"}, {"aud": f"{u.scheme}://{u.netloc}", "exp": int(time.time()) + 3600, "sub": CONTACT}))
    r, s = decode_dss_signature(key.sign(said.encode(), ec.ECDSA(hashes.SHA256())))
    return f"vapid t={said}.{_b64(r.to_bytes(32, 'big') + s.to_bytes(32, 'big'))}, k={_public(key)}"


# ---------- the driver's phones ----------


def add(did: str, address: str) -> None:
    def edit(was: dict | None) -> dict:
        phones = (was or {}).get("phones") or {}
        mine = phones.pop(address, [])
        return {"phones": dict([*phones.items(), (address, mine)][-PHONES:])}

    kv.change(OF + did, edit, LASTS_S)


def forget(did: str) -> None:
    """They went offline or signed out."""
    kv.delete(OF + did)


def _drop(did: str, address: str) -> None:
    def edit(was: dict | None) -> dict | None:
        if not was or address not in was["phones"]:
            return None
        return {"phones": {a: v for a, v in was["phones"].items() if a != address}}

    kv.change(OF + did, edit, LASTS_S)


def take(did: str, address: str) -> list[dict[str, Any]]:
    """What this phone hasn't been told yet, once."""
    waiting: list[dict[str, Any]] = []

    def edit(was: dict | None) -> dict | None:
        waiting[:] = (was or {}).get("phones", {}).get(address, [])
        return {"phones": {**was["phones"], address: []}} if was and waiting else None

    kv.change(OF + did, edit, LASTS_S)
    return [a for a in waiting if time.time() - a["at"] < WORTH_S]


# ---------- sending ----------


def _post(address: str, auth: str) -> int:
    req = urllib.request.Request(address, method="POST", data=b"", headers={"Authorization": auth, "TTL": str(WORTH_S), "Urgency": "high"})
    try:
        with urllib.request.urlopen(req, timeout=3) as r:
            return r.status
    except urllib.error.HTTPError as e:
        return e.code


def _tell(dids: list[str], kind: str, oid: str) -> None:
    try:
        alert = {"kind": kind, "order": oid, "at": time.time()}
        to: list[tuple[str, str]] = []
        for did, has in zip(dids, kv.fetch_all([OF + d for d in dids])):
            if not has or not has["phones"]:
                continue
            now = kv.change(OF + did, lambda was: {"phones": {a: [*v, alert][-5:] for a, v in was["phones"].items()}} if was else None, LASTS_S)
            to += [(did, a) for a in (now or {}).get("phones", {})]
        if not to:
            return
        key = _key()

        def one(who: tuple[str, str]) -> None:
            did, address = who
            try:
                said = _post(address, _signed(key, address))
                if said in (404, 410):  # that browser doesn't want them any more
                    _drop(did, address)
                elif said >= 400:
                    log.warning("driver alert refused: %s from %s", said, urlsplit(address).hostname)
            except Exception as e:
                log.warning("driver alert not sent: %s", type(e).__name__)

        with ThreadPoolExecutor(8) as pool:
            list(pool.map(one, to))
    except Exception as e:  # the order matters more than the alert
        log.warning("driver alerts: %s: %s", type(e).__name__, e)


def offer(o: dict[str, Any], but: str = "") -> None:
    """An order anyone can take: tell every online driver who isn't on a delivery, except the one who gave it back."""
    if o.get("driver") or o["status"] not in ("confirmed", "packed") or not orders.payable(o):
        return
    try:
        if pilot_rules.holding():
            return  # it waits for the team's routes
        dids = [d["id"] for d in drivers.active() if d["id"] != but]
        if not any(kv.fetch_all([OF + d for d in dids])):
            return  # nobody to tell: don't read every order for nothing
        busy = {(x.get("driver") or {}).get("id") for x in orders.all_orders() if x["status"] in ("confirmed", "packed", "out")}
    except Exception as e:
        return log.warning("driver alerts: %s: %s", type(e).__name__, e)
    _tell([d for d in dids if d not in busy], "offer", o["id"])


def given(did: str, oid: str) -> None:
    _tell([did], "given", oid)


def route(did: str, oid: str) -> None:
    """The team sent them a route; `oid` is its first stop. One alert, however many bags."""
    _tell([did], "route", oid)


def gone(did: str, oid: str) -> None:
    """Taken off them, or canceled, by the team."""
    _tell([did], "gone", oid)


def message(o: dict[str, Any]) -> None:
    if o.get("driver"):
        _tell([o["driver"]["id"]], "message", o["id"])
