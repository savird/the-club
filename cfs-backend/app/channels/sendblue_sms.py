"""Val's texting through Sendblue (NORA_SMS_PROVIDER=sendblue): iMessage from a hosted number,
so it works without Messages on this Mac and needs no 10DLC or toll-free registration.

Out: each bubble is one Sendblue message from SENDBLUE_FROM_NUMBER, with a typing indicator first.
In:  Sendblue posts each incoming message to the shop's public address,
     /api/nora/sms/sendblue?key=..., which passes it here. The key is derived from the API secret,
     so only Sendblue (which we told the URL) can reach Val this way. Never log that URL with its key.
The webhook is registered with Sendblue automatically once the public address is known.

Free Sendblue accounts can only message contacts verified in the Sendblue dashboard.
"""
import hashlib
import hmac
import json
import logging
import os
import urllib.error
import urllib.parse
import urllib.request

from app.core import config  # noqa: F401  (loads .env files)

log = logging.getLogger("val.sendblue")

KEY_ID = os.getenv("SENDBLUE_API_KEY_ID", "").strip()
SECRET = os.getenv("SENDBLUE_API_SECRET", "").strip()
FROM = os.getenv("SENDBLUE_FROM_NUMBER", "").strip()
WEBHOOK_PATH = "/api/nora/sms/sendblue"
API = "https://api.sendblue.com"

inbound: dict = {"webhook": None, "note": "not set up yet"}  # shown in /sms/status
_registered = ""  # the full webhook URL (with its key) Sendblue was last given


def configured() -> bool:
    return bool(KEY_ID and SECRET and FROM)


def webhook_key() -> str:
    """The secret part of the webhook URL. Stable for a given API secret."""
    return hmac.new(SECRET.encode(), b"nora-sendblue-webhook", hashlib.sha256).hexdigest()[:32]


def key_ok(key: str) -> bool:
    return bool(SECRET and key) and hmac.compare_digest(webhook_key().encode(), key.encode())


def _call(path: str, body: dict | None = None, method: str = "GET") -> dict:
    req = urllib.request.Request(
        API + path,
        data=json.dumps(body).encode() if body is not None else None,
        method=method,
        headers={"sb-api-key-id": KEY_ID, "sb-api-secret-key": SECRET, "Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        try:
            b = json.loads(e.read())
            detail = b.get("error_message") or b.get("message") or b.get("error") or f"HTTP {e.code}"
        except Exception:
            detail = f"HTTP {e.code}"
        raise RuntimeError(f"Sendblue: {detail}") from None


def send(to: str, content: str) -> str:
    """Message `content` to `to`; returns the message handle."""
    if not configured():
        raise RuntimeError("Sendblue isn't set up: SENDBLUE_API_KEY_ID, SENDBLUE_API_SECRET and SENDBLUE_FROM_NUMBER are needed.")
    r = _call("/api/send-message", {"from_number": FROM, "number": to, "content": content[:18000]}, "POST")
    if r.get("status") in ("ERROR", "DECLINED") or r.get("error_message"):
        raise RuntimeError(f"Sendblue: {r.get('error_message') or r.get('status')}")
    return r.get("message_handle", "")


def recent_inbound(limit: int = 25) -> list[dict]:
    """The newest messages people sent to Val's line, newest first (one-to-one only).
    Polled as well as the webhook, because Sendblue doesn't always deliver the webhook."""
    q = urllib.parse.urlencode({"limit": limit, "is_outbound": "false"})
    r = _call(f"/api/v2/messages?{q}")
    rows = r.get("data") if isinstance(r, dict) else r
    return [
        m for m in rows or []
        if not m.get("is_outbound") and not m.get("group_id") and m.get("message_handle")
        and (not FROM or m.get("to_number") in (FROM, None, "") or m.get("sendblue_number") == FROM)
    ]


def typing(to: str) -> None:
    """Show the "..." bubble. Best effort: it only works once a conversation exists."""
    try:
        _call("/api/send-typing-indicator", {"number": to, "from_number": FROM}, "POST")
    except Exception:
        pass


def point_webhook(public_url: str) -> None:
    """Have Sendblue send incoming messages to the shop at `public_url` (and drop old Val URLs)."""
    global _registered
    url = f"{public_url.rstrip('/')}{WEBHOOK_PATH}?key={webhook_key()}"
    if _registered == url:
        return
    try:
        current = _call("/api/account/webhooks").get("webhooks", {}).get("receive", []) or []
        urls = [w if isinstance(w, str) else w.get("url", "") for w in current]
        stale = [u for u in urls if WEBHOOK_PATH in u and u != url]
        if stale:
            _call("/api/account/webhooks", {"webhooks": stale, "type": "receive"}, "DELETE")
        if url not in urls:
            _call("/api/account/webhooks", {"webhooks": [url], "type": "receive"}, "POST")
        inbound.update(webhook=f"{public_url.rstrip('/')}{WEBHOOK_PATH}", note="incoming messages reach Val")
        _registered = url
        log.warning("Sendblue sends messages to %s on to %s%s", FROM, public_url.rstrip("/"), WEBHOOK_PATH)
    except Exception as e:
        inbound.update(webhook=None, note=f"couldn't set the webhook: {e}")
        log.warning(inbound["note"])
