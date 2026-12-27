"""Gets a person on the phone, through Telnyx or Twilio. The one place calls are placed: "Speak to
someone" on the site, Val's own tool, and the team's call-backs all come here.

How a call goes: Val rings the caller (a member's number on file, or the number a guest gave) and,
once they pick up, rings whoever is on support (store/shifts.py) one after another, with Val's number
as caller ID on both legs. If nobody is on, REP_CALL_TO rings. They press 1 to take it. Only that
counts as connected: a voicemail or a pocket that "answers" doesn't. If nobody takes it, the caller is told so, their number is texted to
whoever is on support, and the call waits in the admin's queue for a call back.

CALL_PROVIDER picks the service: "telnyx" (TELNYX_* settings) or "twilio" (TWILIO_*, the default).
CALL_API_BASE points both at a stand-in phone service for testing (tests/fake_phone.py).
"""
import base64
import hmac
import html
import json
import logging
import os
import re
import secrets
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

from app.channels import support, twilio_sms
from app.core import config  # noqa: F401  (loads .env files)
from app.store import accounts, admins, call_log, kv, shifts

log = logging.getLogger("val.calls")

ACTIVE_S = 120  # a call still ringing after this long lost its report; let them try again
ASK_LIMIT = 3  # calls one visitor or one number gets in each window
ASK_WINDOW_S = 600
DAY_LIMIT = 8  # and in a day

TEAM_HAS_IT = "The team has your number and will call you back."
# What the caller is told, by how far the call got. Nothing here says "connected" until it is.
MESSAGES = {
    "calling": "Calling your phone now. Pick up and we'll ring someone for you.",
    "ringing": "Your phone is ringing. Pick up and we'll ring someone for you.",
    "answered": "You're on the line. We're ringing someone from the team now.",
    "connected": "You're connected to someone from the team.",
    "missed": f"No one could pick up just now. {TEAM_HAS_IT}",
    "unanswered": f"We rang, but the call wasn't picked up. {TEAM_HAS_IT}",
    "failed": f"We couldn't place the call. {TEAM_HAS_IT}",
    "requested": TEAM_HAS_IT,
}


def e164(phone: str) -> str:
    """A US number as +1XXXXXXXXXX, or "" if it isn't one."""
    d = re.sub(r"\D", "", phone or "")
    return f"+1{d}" if len(d) == 10 else f"+{d}" if len(d) == 11 and d.startswith("1") else ""


def next_rep(call: dict[str, Any] | None = None) -> str:
    """The phone to ring next for this call, or "" when everyone has been tried. Looked up each time, so
    a hand-off counts even while a call is ringing. One at a time: ringing several phones at once would
    let one person's voicemail pick up for everybody."""
    on = [f"+1{p['phone']}" for p in shifts.on_shift()]
    if not on:
        usual = e164(os.getenv("REP_CALL_TO", ""))
        on = [usual] if usual and not shifts.went_off(admins.phone10(usual)) else []
    tried = [*(call or {}).get("tried", []), (call or {}).get("phone")]  # never the caller's own phone
    return next((p for p in on if p not in tried), "")


def provider() -> tuple[str, str] | None:
    """(name, caller-ID number) of the configured call service, or None if it isn't set up."""
    if os.getenv("CALL_PROVIDER", "").strip().lower() == "telnyx":
        frm = e164(os.getenv("TELNYX_FROM_NUMBER", ""))
        ok = all(os.getenv(k) for k in ("TELNYX_API_KEY", "TELNYX_ACCOUNT_SID", "TELNYX_TEXML_APP_ID"))
        return ("telnyx", frm) if ok and frm else None
    frm = e164(os.getenv("TWILIO_FROM_NUMBER", ""))
    ok = all(os.getenv(k) for k in ("TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN"))
    return ("twilio", frm) if ok and frm else None


def callback_base(origin: str = "") -> str:
    """Where the phone service reports back: it must be an address reachable from the internet."""
    local = not origin or re.search(r"localhost|127\.0\.0\.1", origin)
    base = os.getenv("CALL_CALLBACK_BASE") or (os.getenv("NORA_LINK_URL") if local else origin)
    return (base or "https://the-club-8lz9.vercel.app").rstrip("/")


# ------------------------------------------------------------ what the phone service does (TwiML / TeXML)

def _xml(body: str) -> str:
    return f'<?xml version="1.0" encoding="UTF-8"?><Response>{body}</Response>'


def _say(text: str) -> str:
    return f'<Say voice="Polly.Joanna">{html.escape(text)}</Say>'


def _step_url(base: str, call: dict, step: str, rep: str = "") -> str:
    q = urllib.parse.urlencode({"step": step, "call": call["id"], "key": call["key"], **({"rep": rep} if rep else {})})
    return html.escape(f"{base}/api/call-rep/texml?{q}")


HELLO = "Hi, this is Val. Stay on the line while I ring someone from the team."


def _bridge_xml(call: dict, rep: str, caller_id: str, base: str, say: str = HELLO) -> str:
    """The caller's leg: a hello, then ring `rep`, who is screened before they're joined."""
    call_log.update(call["id"], tried=[*call.get("tried", []), rep])
    return _xml(
        _say(say)
        + f'<Dial callerId="{html.escape(caller_id)}" timeout="25" action="{_step_url(base, call, "after")}" method="POST">'
        + f'<Number url="{_step_url(base, call, "screen", rep)}" method="POST">{html.escape(rep)}</Number></Dial>'
    )


def _screen_xml(call: dict, base: str, rep: str) -> str:
    """The representative's leg, before the two are joined: press 1 to take the call."""
    return _xml(
        f'<Gather numDigits="1" timeout="8" action="{_step_url(base, call, "accept", rep)}" method="POST">'
        + _say(f"This is Val, with {'a member' if call.get('member') else 'a guest'} on the line. Press 1 to take the call.")
        + "</Gather><Hangup/>"
    )


SORRY = _xml(_say("Sorry, no one could pick up just now. We have your number and will call you back.") + "<Hangup/>")
HANGUP = _xml("<Hangup/>")


def texml(step: str, cid: str, key: str, form: dict[str, str], origin: str) -> str:
    """The next instructions for a call. `step` is empty when someone dials Val's number."""
    base = callback_base(origin)
    if not step:
        return _inbound(form, base)
    call = call_log.get(cid)
    if not call or not secrets.compare_digest(call.get("key") or "", key):
        return HANGUP
    if step == "screen":
        call_log.update(cid, status="answered")  # the caller is on the line, and the representative picked up
        return _screen_xml(call, base, form.get("rep", ""))
    if step == "accept":
        if form.get("Digits", "").strip() != "1":
            return HANGUP
        c = call_log.update(cid, status="connected", taken_by=admins.phone10(form.get("rep", "")))
        return _xml("") if c and c["status"] == "connected" else HANGUP  # empty: the two are joined
    if step == "after":
        # The service's own DialCallStatus isn't used: neither says what it sends when the
        # representative's phone was answered but nobody pressed 1.
        if call["status"] == "connected":
            call_log.update(cid, ended=time.time())  # calls to Val's number send no other report that it's over
            return HANGUP
        p, rep = provider(), next_rep(call)
        if p and rep and call["status"] not in call_log.FINAL:  # not if the caller has already hung up
            return _bridge_xml(call, rep, p[1], base, say="Still trying. Ringing someone else from the team.")
        _ended(call_log.update(cid, status="missed"))
        return SORRY
    return HANGUP


def from_service(form: dict[str, str], posted: dict[str, str], query: str, headers: Any) -> bool:
    """Is this really the phone service, asking about someone who dialed Val? Twilio signs what it sends.
    Telnyx names our account, which isn't shown anywhere; CALL_INBOUND_KEY (added to the address in Telnyx as
    ?inbound=...) is checked instead when it's set."""
    if key := os.getenv("CALL_INBOUND_KEY", ""):
        return hmac.compare_digest(form.get("inbound", "").encode(), key.encode())
    p = provider()
    if p and p[0] == "twilio":
        url = f"{headers.get('x-club-origin', '').rstrip('/')}/api/call-rep/texml{'?' + query if query else ''}"
        return twilio_sms.signature_ok(url, posted, headers.get("x-twilio-signature", ""), os.getenv("TWILIO_AUTH_TOKEN", ""))
    ok = bool(p) and hmac.compare_digest(form.get("AccountSid", "").encode(), os.getenv("TELNYX_ACCOUNT_SID", "").encode())
    if not ok:
        log.warning("refused an inbound call request that didn't come from the phone service")
    return ok


def _inbound(form: dict[str, str], base: str) -> str:
    """Someone dialed Val's number: log it, then ring the representative for them."""
    phone = e164(form.get("From", "")) or form.get("From", "")[:40]
    p, rep = provider(), next_rep({"phone": phone})
    entry = {"member": (accounts.by_phone(phone) or {}).get("id"), "phone": phone, "via": "inbound", "provider": p[0] if p else ""}
    if not (p and rep):
        _ended(call_log.add(**entry, status="missed"))
        return SORRY
    return _bridge_xml(call_log.add(**entry, status="answered"), rep, p[1], base)


def report(cid: str, key: str, call_status: str) -> None:
    """The phone service's report on the caller's leg (StatusCallback)."""
    call = call_log.get(cid)
    if not call or not secrets.compare_digest(call.get("key") or "", key):
        return
    status = {
        "ringing": "ringing", "in-progress": "answered", "answered": "answered",
        "no-answer": "unanswered", "busy": "unanswered", "canceled": "unanswered", "failed": "failed",
        "completed": "missed",  # it ended; stays "connected" if someone had taken it
    }.get(call_status.strip().lower())
    if status:
        _ended(call_log.update(cid, status=status, ended=time.time() if status in call_log.FINAL else None))


def _ended(call: dict | None) -> None:
    """If a call ended without them reaching anyone, pass their number to whoever is on support."""
    if call and call["status"] in support.NEEDS_US:
        support.needs_call_back(call)


# ------------------------------------------------------------ placing a call

def _request(name: str, to: str, frm: str, xml: str, status_url: str) -> urllib.request.Request:
    base = os.getenv("CALL_API_BASE", "").rstrip("/")
    if name == "telnyx":
        return urllib.request.Request(
            f"{base or 'https://api.telnyx.com'}/v2/texml/Accounts/{os.getenv('TELNYX_ACCOUNT_SID')}/Calls",
            data=json.dumps({"ApplicationSid": os.getenv("TELNYX_TEXML_APP_ID"), "To": to, "From": frm, "Texml": xml,
                             "StatusCallback": status_url, "StatusCallbackMethod": "POST",
                             "StatusCallbackEvent": "initiated ringing answered completed"}).encode(),
            headers={"Authorization": f"Bearer {os.getenv('TELNYX_API_KEY')}", "Content-Type": "application/json"},
            method="POST",
        )
    sid, token = os.getenv("TWILIO_ACCOUNT_SID"), os.getenv("TWILIO_AUTH_TOKEN")
    # Trial Twilio accounts refuse inline TwiML, so the call fetches it from Twilio's echo twimlet.
    fields = [("To", to), ("From", frm), ("Url", "https://twimlets.com/echo?" + urllib.parse.urlencode({"Twiml": xml})),
              ("StatusCallback", status_url), *(("StatusCallbackEvent", e) for e in ("initiated", "ringing", "answered", "completed"))]
    return urllib.request.Request(
        f"{base or 'https://api.twilio.com'}/2010-04-01/Accounts/{sid}/Calls.json",
        data=urllib.parse.urlencode(fields).encode(),
        headers={"Authorization": "Basic " + base64.b64encode(f"{sid}:{token}".encode()).decode()},
        method="POST",
    )


def _allowed(phone: str, visitor: str) -> bool:
    """Anyone can ask for a call, so it can't be used to ring phones over and over."""
    windows = ((ASK_WINDOW_S, ASK_LIMIT), (60 * 60 * 24, DAY_LIMIT))
    return all([kv.incr(f"club:calls:limit:{who}:{s}:{int(time.time() // s)}", s) <= limit  # a list: count them all
                for who in (phone, visitor) if who for s, limit in windows])


def _result(ok: bool, message: str, call: dict | None = None) -> dict[str, Any]:
    return {"ok": ok, "message": message, "call": call["id"] if call else None, "status": call["status"] if call else None}


def place(*, phone: str, via: str, member: str | None = None, guest: str | None = None, visitor: str = "", origin: str = "", later: bool = False) -> dict[str, Any]:
    """Rings `phone` and, when it's picked up, the representative. `visitor` (an IP address) limits
    guests. Whatever goes wrong, the number goes to the team for a call back; with `later` that's all
    that happens, because they'd rather be called back than wait."""
    to = e164(phone)
    if not to:
        return _result(False, "That needs to be a 10-digit US phone number.")
    p, rep = provider(), next_rep({"phone": to})
    if not rep and via == "callback":
        return _result(False, "Nobody is on support, so there's no one to connect them to. Go on first.")
    with kv.lock(f"club:calls:to:{to}"):  # a double tap rings once
        now = time.time()
        current = next((c for c in call_log.all_calls() if c["phone"] == to and c["status"] not in call_log.FINAL and now - c["at"] < ACTIVE_S), None)
        if current:
            return _result(True, MESSAGES[current["status"]], current)
        if via != "callback" and not _allowed(to, visitor):
            return _result(False, "That's a lot of calls in a row. Try again in a few minutes.")
        # Logged before it's placed, so the service's first report always finds it.
        call = call_log.add(member=member, guest=guest, phone=to, via=via, provider=p[0] if p else "", status="requested" if later else "calling" if p and rep else "failed")
    if later:
        _ended(call)
        return _result(True, MESSAGES["requested"], call)
    if not (p and rep):
        _ended(call)
        return _result(False, f"{'No one is taking calls' if p else 'Calls are not working'} right now, so we couldn't place one. {TEAM_HAS_IT}", call)
    base = callback_base(origin)
    status_url = f"{base}/api/call-rep/status?{urllib.parse.urlencode({'call': call['id'], 'key': call['key']})}"
    try:
        with urllib.request.urlopen(_request(p[0], to, p[1], _bridge_xml(call, rep, p[1], base), status_url), timeout=15):
            pass
    except Exception as e:  # refused by the service, or the network
        detail = e.read()[:300] if isinstance(e, urllib.error.HTTPError) else ""
        log.error("%s call failed: %s %r", p[0], e, detail)
        _ended(failed := call_log.update(call["id"], status="failed"))
        return _result(False, MESSAGES["failed"], failed)
    return _result(True, MESSAGES["calling"], call)


def status(cid: str) -> dict[str, Any] | None:
    """How a call is going, in the caller's words."""
    c = call_log.get(cid)
    if not c:
        return None
    return {"status": c["status"], "message": MESSAGES[c["status"]], "done": c["status"] in call_log.FINAL}
