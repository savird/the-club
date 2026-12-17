"""Gets a person on the phone (same as the site's /api/call-rep), through Telnyx or Twilio.

Member (their phone is on file): the club calls the member and, when they answer, connects them to
the representative (REP_CALL_TO), with the club's number as caller ID on both legs.
Guest: the representative's phone rings and hears one spoken line.

CALL_PROVIDER picks the service: "telnyx" (TELNYX_* settings) or "twilio" (TWILIO_*, the default).
"""
import base64
import html
import json
import os
import re
import secrets
import time
import urllib.error
import urllib.parse
import urllib.request

from app.store import call_log
from app.core import config  # noqa: F401  (loads .env files)

COOLDOWN_S = 30
REP_CALL_LINE = os.getenv("REP_CALL_LINE") or (
    "This is a demo recording. In a real scenario, you would be talking to a representative."
)
_last: dict[str, float] = {}  # per number called


def _e164(phone: str) -> str:
    d = re.sub(r"\D", "", phone or "")
    return f"+1{d}" if len(d) == 10 else f"+{d}" if len(d) == 11 and d.startswith("1") else ""


def _announce_xml() -> str:
    return f'<?xml version="1.0" encoding="UTF-8"?><Response><Pause length="2"/><Say voice="Polly.Joanna">{html.escape(REP_CALL_LINE)}</Say></Response>'


# Where the phone service reports back (the hosted shop: it must be reachable from the internet).
CALLBACK_BASE = (os.getenv("CALL_CALLBACK_BASE") or os.getenv("NORA_LINK_URL") or "https://the-club-8lz9.vercel.app").rstrip("/")


def _bridge_xml(rep: str, caller_id: str, call_id: str) -> str:
    action = html.escape(f"{CALLBACK_BASE}/api/call-rep/texml?step=after&call={call_id}")
    return (
        '<?xml version="1.0" encoding="UTF-8"?><Response>'
        '<Say voice="Polly.Joanna">Hi, this is The Club. Connecting you to a representative now.</Say>'
        f'<Dial callerId="{html.escape(caller_id)}" timeout="25" action="{action}" method="POST"><Number>{html.escape(rep)}</Number></Dial>'
        '</Response>'
    )


def _provider() -> tuple[str, str] | None:
    """(name, caller-ID number) of the configured call service, or None if it isn't set up."""
    if os.getenv("CALL_PROVIDER", "").strip().lower() == "telnyx":
        frm = _e164(os.getenv("TELNYX_FROM_NUMBER", ""))
        ok = all(os.getenv(k) for k in ("TELNYX_API_KEY", "TELNYX_ACCOUNT_SID", "TELNYX_TEXML_APP_ID"))
        return ("telnyx", frm) if ok and frm else None
    frm = _e164(os.getenv("TWILIO_FROM_NUMBER", ""))
    ok = all(os.getenv(k) for k in ("TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN"))
    return ("twilio", frm) if ok and frm else None


def _request(name: str, to: str, frm: str, xml: str, guest: bool, call_id: str) -> urllib.request.Request:
    status = f"{CALLBACK_BASE}/api/call-rep/status?call={call_id}"
    if name == "telnyx":
        return urllib.request.Request(
            f"https://api.telnyx.com/v2/texml/Accounts/{os.getenv('TELNYX_ACCOUNT_SID')}/Calls",
            data=json.dumps({"ApplicationSid": os.getenv("TELNYX_TEXML_APP_ID"), "To": to, "From": frm, "Texml": xml,
                             "StatusCallback": status, "StatusCallbackMethod": "POST"}).encode(),
            headers={"Authorization": f"Bearer {os.getenv('TELNYX_API_KEY')}", "Content-Type": "application/json"},
            method="POST",
        )
    sid, token = os.getenv("TWILIO_ACCOUNT_SID"), os.getenv("TWILIO_AUTH_TOKEN")
    # Trial Twilio accounts refuse inline TwiML, so the call fetches it from Twilio's echo twimlet.
    url = (guest and os.getenv("REP_CALL_TWIML_URL")) or "https://twimlets.com/echo?" + urllib.parse.urlencode({"Twiml": xml})
    return urllib.request.Request(
        f"https://api.twilio.com/2010-04-01/Accounts/{sid}/Calls.json",
        data=urllib.parse.urlencode({"To": to, "From": frm, "Url": url, "StatusCallback": status}).encode(),
        headers={"Authorization": "Basic " + base64.b64encode(f"{sid}:{token}".encode()).decode()},
        method="POST",
    )


def call_representative(member_phone: str = "", member_id: str | None = None) -> tuple[bool, str]:
    """`member_phone` comes from the member's profile, never from what the shopper typed."""
    provider, rep = _provider(), _e164(os.getenv("REP_CALL_TO", ""))
    if not (provider and rep):
        return False, "Calling a representative isn't set up right now."
    name, frm = provider
    member = _e164(member_phone)
    call_id = secrets.token_hex(6)
    to, xml = (member, _bridge_xml(rep, frm, call_id)) if member else (rep, _announce_xml())
    entry = {"member": member_id if member else None, "phone": member, "via": "nora", "provider": name, "call_id": call_id}
    if time.time() - _last.get(to, 0) < COOLDOWN_S:
        return True, "Their phone is already ringing." if member else "A representative is already being called."
    _last[to] = time.time()
    try:
        with urllib.request.urlopen(_request(name, to, frm, xml, not member, call_id), timeout=15):
            pass
    except urllib.error.HTTPError as e:
        print(f"{name} call failed: {e.code} {e.read()[:300]!r}")
        _last.pop(to, None)
        call_log.add(**entry, status="failed")
        return False, "The call couldn't be placed just now."
    except Exception as e:  # network
        print(f"{name} call failed: {e}")
        _last.pop(to, None)
        call_log.add(**entry, status="failed")
        return False, "The call couldn't be placed just now."
    call_log.add(**entry)
    if member:
        return True, "Their own phone is ringing now; when they pick up they're connected to a representative."
    return True, "A representative's phone is ringing now."
