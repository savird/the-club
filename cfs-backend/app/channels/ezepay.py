"""eZePay (Western Alliance Bank receivables) — a MOCK of the integration, for the demo.

Nothing here talks to a bank. It models how the Complete package would plug into Val:

  secure hand-off   checkout opens an eZePay payment page (/pay/ezepay/<session>) for the order;
                    the member approves an ACH debit from their enrolled account and comes back
  real-time postback  eZePay posts each payment event to us, signed (HMAC-SHA256, header
                    x-ezepay-signature: t=<ts>,v1=<hex>); we verify it and mark the order paid,
                    and only a paid order is offered to drivers
  text-to-pay       a text order gets a pay link in Val's reply
  IVR / CSR         the team takes a phone payment from the enrolled account (admin Payments)
  enrolled/auto-pay the membership bills itself from the enrolled account; statements are the
                    bill presentment
  AR file download  a daily reconciliation CSV for the admin

ACH: an authorized payment is "pending" until it settles (the team can mark it settled, or
simulate an R01 return, from the admin). Bank details are never stored here; only the masked
account label eZePay returns.
"""
import hashlib
import hmac
import json
import random
import secrets
import string
import time
from datetime import date, datetime, timedelta, timezone
from typing import Any

import os

from app.agent import shop
from app.core import config
from app.store import accounts, cart_store, kv, orders

AZ = timezone(timedelta(hours=-7))
PAYEE = "Val Dispensary"
SECRET = os.getenv("EZEPAY_POSTBACK_SECRET") or secrets.token_hex(32)  # unset: only this process can sign one
PAYMENTS_KEY = "club:ezepay:payments"
SESSIONS_KEY = "club:ezepay:sessions"
POSTBACKS_KEY = "club:ezepay:postbacks"
AUTOPAY_KEY = "club:ezepay:autopay"
TTL_S = 60 * 60 * 24 * 60
PAID = ("authorized", "settled")  # an order in one of these may go to a driver
CHANNELS = ("web", "text", "phone", "team", "autopay")
RETURN_CODES = {"R01": "Insufficient funds", "R02": "Account closed", "R03": "No account / unable to locate", "R10": "Customer advises not authorized"}


def connected() -> bool:
    """Whether a real bank payment can be taken. While it can't, nobody is shown a payment that looks real."""
    return bool(shop.SETTINGS["payments"]["bank_connected"])


def _member_profile(mid: str | None) -> dict:
    m = accounts.get(mid) or {}
    return m


def _member_name(mid: str | None) -> str:
    m = _member_profile(mid)
    if not m:
        return "Guest"
    last = (m.get("last") or "").strip()
    return f"{m.get('first', '')} {last[:1] + '.' if last else ''}".strip()


def enrolled_account(mid: str | None) -> dict | None:
    """The member's enrolled bank account, as eZePay shows it (masked). Guests have none."""
    if not mid or not connected():
        return None  # no bank is connected, so nobody has enrolled an account
    return (accounts.get(mid) or {}).get("bank")


def _rid(prefix: str, n: int = 8) -> str:
    return prefix + "".join(secrets.choice(string.ascii_uppercase + string.digits) for _ in range(n))


# ---------- sessions (secure hand-off) ----------

def _sessions() -> dict[str, dict]:
    return kv.fetch(SESSIONS_KEY) or {}


def create_session(oid: str, channel: str = "web", return_path: str = "") -> dict | None:
    o = orders.get(oid)
    if not o:
        return None
    # one open session per order (a second Place order or text reuses it)
    if s := next((s for s in _sessions().values() if s["order"] == oid and s["status"] == "open"), None):
        return s
    sid = _rid("cs_", 24).lower()
    s = {"id": sid, "order": oid, "member": o.get("member"), "amount": o.get("total") or 0, "channel": channel if channel in CHANNELS else "web",
         "return_path": return_path or f"/orders/{oid}", "status": "open", "created_at": time.time()}
    # keep the newest 200
    kv.change(SESSIONS_KEY, lambda now: dict(sorted({**(now or {}), sid: s}.items(), key=lambda kv_: -kv_[1]["created_at"])[:200]), TTL_S)
    orders.set_payment(oid, {**(o.get("payment") or {}), "status": (o.get("payment") or {}).get("status") or "awaiting", "session": sid, "channel": s["channel"]})
    return s


def session_view(sid: str) -> dict | None:
    s = _sessions().get(sid)
    if not s:
        return None
    o = orders.get(s["order"]) or {}
    lines = []
    for l in o.get("lines", []):
        p = shop.BY_ID.get(l["id"])
        if p:
            lines.append({"id": l["id"], "name": p["name"], "qty": l["qty"]})
    m = _member_profile(s.get("member"))
    return {**s, "payee": PAYEE, "member_first": m.get("first") or "", "enrolled": enrolled_account(s.get("member")),
            "order_summary": {"id": o.get("id"), "lines": lines, "total": o.get("total") or 0, "tip": o.get("tip") or 0,
                              "day": o.get("day"), "slot": o.get("slot"), "address_label": o.get("address_label")}}


def authorize(sid: str, account: Any = "enrolled") -> dict:
    """The member approves the ACH debit on the payment page."""
    s = _sessions().get(sid)
    if not s:
        raise ValueError("This payment link has expired.")
    if not connected():
        raise ValueError("Bank payment isn't available yet. Nothing has been charged.")
    if s["status"] == "paid":
        return {"payment": get_payment(s.get("payment") or ""), "return_path": s["return_path"]}
    if account == "enrolled":
        acct = enrolled_account(s.get("member"))
        if not acct:
            raise ValueError("No enrolled account. Enter a bank account.")
        label = acct["label"]
    else:
        routing = "".join(ch for ch in str(account.get("routing", "")) if ch.isdigit())
        number = "".join(ch for ch in str(account.get("account", "")) if ch.isdigit())
        if len(routing) != 9 or not _aba_ok(routing):
            raise ValueError("That routing number isn't valid.")
        if not 4 <= len(number) <= 17:
            raise ValueError("Enter the account number.")
        label = f"{'Savings' if account.get('type') == 'savings' else 'Checking'} ••••{number[-4:]}"
    pay = record_payment(s["order"], s["channel"], label)
    _session_paid(sid, pay["id"])
    return {"payment": pay, "return_path": s["return_path"]}


def _session_paid(sid: str, pid: str) -> None:
    def edit(sessions: dict | None) -> dict | None:
        if not sessions or sid not in sessions:
            return None
        sessions[sid].update(status="paid", payment=pid, paid_at=time.time())
        return sessions

    kv.change(SESSIONS_KEY, edit, TTL_S)


def _aba_ok(r: str) -> bool:
    d = [int(c) for c in r]
    return (3 * (d[0] + d[3] + d[6]) + 7 * (d[1] + d[4] + d[7]) + (d[2] + d[5] + d[8])) % 10 == 0


# ---------- payments + postbacks ----------

def all_payments() -> list[dict]:
    return kv.fetch(PAYMENTS_KEY) or []


def get_payment(pid: str) -> dict | None:
    return next((p for p in all_payments() if p["id"] == pid), None)


def _save_payment(p: dict) -> None:
    kv.change(PAYMENTS_KEY, lambda ps: [p, *(x for x in ps or [] if x["id"] != p["id"])][:500], TTL_S)


def record_payment(oid: str, channel: str, account_label: str) -> dict:
    """eZePay accepted an ACH debit: it's pending until it settles. eZePay then posts it back to us."""
    o = orders.get(oid) or {}
    now = time.time()
    p = {"id": _rid("EZP-", 8), "order": oid, "member": o.get("member"), "member_name": _member_name(o.get("member")),
         "channel": channel if channel in CHANNELS else "web", "method": "ACH", "account": account_label,
         "amount": round(float(o.get("total") or 0), 2), "status": "pending", "created_at": now,
         "trace": f"{random.randint(10**14, 10**15 - 1)}", "sec_code": "TEL" if channel == "phone" else "WEB"}
    _save_payment(p)
    send_postback("payment.authorized", p)
    return p


def sign(body: bytes, ts: int | None = None) -> str:
    ts = ts or int(time.time())
    mac = hmac.new(SECRET.encode(), f"{ts}.".encode() + body, hashlib.sha256).hexdigest()
    return f"t={ts},v1={mac}"


def signature_ok(body: bytes, header: str) -> bool:
    try:
        parts = dict(x.split("=", 1) for x in header.split(","))
        ts = int(parts["t"])
    except Exception:
        return False
    if abs(time.time() - ts) > 300:
        return False
    want = hmac.new(SECRET.encode(), f"{ts}.".encode() + body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(want, parts.get("v1", ""))


def send_postback(event: str, p: dict) -> dict:
    """In test mode eZePay's postback is delivered in-process, through the same signed path
    a real one takes (sign → verify → apply)."""
    body = json.dumps({"event": event, "payment": p, "sent_at": int(time.time())}, separators=(",", ":")).encode()
    return handle_postback(body, sign(body))


def handle_postback(body: bytes, header: str) -> dict:
    ok = signature_ok(body, header)
    entry: dict[str, Any] = {"at": time.time(), "signature_ok": ok}
    if not ok:
        entry.update(event="rejected", payment="", order="")
        _log_postback(entry)
        return {"ok": False, "message": "Bad signature."}
    msg = json.loads(body)
    p, event = msg.get("payment") or {}, msg.get("event") or ""
    entry.update(event=event, payment=p.get("id", ""), order=p.get("order", ""))
    _log_postback(entry)
    status = {"payment.authorized": "authorized", "payment.settled": "settled", "payment.returned": "returned"}.get(event)
    if status and p.get("order"):
        info = {"status": status, "id": p.get("id"), "channel": p.get("channel"), "account": p.get("account"),
                "method": "ACH", "processor": "eZePay", "amount": p.get("amount"), "trace": p.get("trace"),
                f"{status}_at": time.time()}
        if status == "returned":
            info["return_code"] = p.get("return_code")
        prev = (orders.get(p["order"]) or {}).get("payment") or {}
        o = orders.set_payment(p["order"], {**prev, **info})
        if status == "authorized" and o:
            cart_store.order_done(o.get("member"), o["id"], o.get("lines") or [])  # bought: out of the bag
            _start_delivery(o)
    return {"ok": True}


def _log_postback(entry: dict) -> None:
    kv.change(POSTBACKS_KEY, lambda log_: [entry, *(log_ or [])][:100], TTL_S)


def _start_delivery(o: dict) -> None:
    """Paid: the delivery starts (Onfleet task, when connected). Drivers see it on their next poll."""
    import asyncio

    from app.channels import delivery

    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        loop = None
    if loop:
        loop.create_task(delivery.dispatch(o))
    else:
        asyncio.run(delivery.dispatch(o))


def postbacks(limit: int = 40) -> list[dict]:
    raw = kv.get(POSTBACKS_KEY) or []
    return (raw if isinstance(raw, list) else [])[:limit]


def settle(pid: str) -> dict | None:
    p = get_payment(pid)
    if not p or p["status"] != "pending":
        return p
    p.update(status="settled", settled_at=time.time())
    _save_payment(p)
    send_postback("payment.settled", p)
    return p


def return_payment(pid: str, code: str = "R01") -> dict | None:
    p = get_payment(pid)
    if not p or p["status"] == "returned":
        return p
    code = code if code in RETURN_CODES else "R01"
    p.update(status="returned", return_code=code, return_reason=RETURN_CODES[code], returned_at=time.time())
    _save_payment(p)
    send_postback("payment.returned", p)
    return p


def pay_with_enrolled(oid: str, channel: str) -> dict:
    """Phone (IVR/CSR) or team payment: debit the member's enrolled account for the order."""
    if not connected():
        raise ValueError("No bank is connected, so a payment can't be taken.")
    o = orders.get(oid)
    if not o:
        raise ValueError("No such order.")
    if (o.get("payment") or {}).get("status") in PAID:
        raise ValueError("That order is already paid.")
    acct = enrolled_account(o.get("member"))
    if not acct:
        raise ValueError("This member has no enrolled account.")
    p = record_payment(oid, channel, acct["label"])
    sid = (o.get("payment") or {}).get("session")
    if sid:
        _session_paid(sid, p["id"])
    return p


# ---------- admin view + reconciliation ----------

def _az_day(ts: float) -> date:
    return datetime.fromtimestamp(ts, AZ).date()


def admin_view() -> dict:
    ps = all_payments()
    today = datetime.now(AZ).date()
    totals = {
        "collected_today": round(sum(p["amount"] for p in ps if p["status"] != "returned" and _az_day(p["created_at"]) == today), 2),
        "pending": round(sum(p["amount"] for p in ps if p["status"] == "pending"), 2),
        "settled": round(sum(p["amount"] for p in ps if p["status"] == "settled"), 2),
        "returned": round(sum(p["amount"] for p in ps if p["status"] == "returned"), 2),
        "count": len(ps),
    }
    awaiting = [{"order": o["id"], "member": o.get("member"), "member_name": _member_name(o.get("member")), "total": o.get("total") or 0,
                 "placed_at": o.get("placed_at"), "channel": (o.get("payment") or {}).get("channel") or "web",
                 "enrolled": bool(enrolled_account(o.get("member")))}
                for o in orders.all_orders() if (o.get("payment") or {}).get("status") in ("awaiting", "returned") and o["status"] != "canceled"]
    return {"payments": ps, "totals": totals, "awaiting": awaiting, "postbacks": postbacks(), "test_mode": True}


def reconciliation_csv(day: str = "") -> tuple[str, str]:
    try:
        d = date.fromisoformat(day) if day else datetime.now(AZ).date()
    except ValueError:
        d = datetime.now(AZ).date()
    rows = [p for p in all_payments() if _az_day(p["created_at"]) == d]
    head = "payment_id,order_id,member,channel,sec_code,account,amount,status,return_code,trace,created_az,settled_az"
    out = [head]

    def az(ts: Any) -> str:
        return datetime.fromtimestamp(ts, AZ).strftime("%Y-%m-%d %H:%M:%S") if ts else ""

    for p in sorted(rows, key=lambda p: p["created_at"]):
        out.append(",".join(str(x).replace(",", " ") for x in (
            p["id"], p["order"], p.get("member") or "guest", p["channel"], p.get("sec_code", "WEB"), p["account"], f"{p['amount']:.2f}",
            p["status"], p.get("return_code") or "", p["trace"], az(p["created_at"]), az(p.get("settled_at")))))
    total = sum(p["amount"] for p in rows if p["status"] != "returned")
    out.append(f"TOTAL,,,,,,{total:.2f},{len(rows)} payments,,,,")
    return "\n".join(out) + "\n", f"ezepay-reconciliation-{d.isoformat()}.csv"


# ---------- auto-pay + statements (bill presentment) ----------

def _autopay_on(mid: str) -> bool:
    return bool((kv.get(AUTOPAY_KEY) or {}).get(mid))


def set_autopay(mid: str, on: bool) -> None:
    kv.change(AUTOPAY_KEY, lambda cur: {**(cur or {}), mid: bool(on)}, TTL_S)


def autopay_view(mid: str) -> dict | None:
    a = accounts.get(mid)
    if not a:
        return None
    settings = config.load("settings.json")
    price = float((settings.get("membership") or {}).get("monthly") or 12)
    plan = a["plan"]
    acct = enrolled_account(mid) or {}
    on = _autopay_on(mid)
    today = datetime.now(AZ).date()
    first_next = (today.replace(day=1) + timedelta(days=32)).replace(day=1)
    statements = []
    this_month = today.replace(day=1)
    for back in range(0, 4) if connected() else []:  # this month first, then the 3 before; no bank, no bills
        start = this_month
        for _ in range(back):
            start = (start - timedelta(days=1)).replace(day=1)
        current = back == 0
        month_orders = [o for o in orders.all_orders() if o.get("member") == mid and o.get("placed_at") and _az_day(o["placed_at"]).replace(day=1) == start]
        items: list[dict[str, Any]] = [{"label": f"{plan} membership", "amount": price}]
        items += [{"label": f"Order {o['id']}", "amount": 0.0,
                   "note": f"${(o.get('total') or 0):.2f} paid at checkout by eZePay (ACH)" if (o.get("payment") or {}).get("status") in PAID else f"${(o.get('total') or 0):.2f} paid at checkout"}
                  for o in month_orders[:6]]
        status = "paid" if (not current or on) else "due"
        statements.append({"id": f"ST-{mid[:3].upper()}-{start:%Y%m}", "period": f"{start:%b %Y}", "amount": price, "status": status,
                           "due": first_next.isoformat() if current and status == "due" else None,
                           "paid_at": f"{start:%Y-%m}-01" if status == "paid" else None,
                           "method": f"Auto-pay · {acct.get('label', '')}" if status == "paid" else None,
                           "items": items})
    return {"member": mid, "enrolled": bool(acct), "autopay": on, "account_label": acct.get("label", ""), "bank": acct.get("bank", ""),
            "plan": {"name": plan, "price": price, "next_bill": first_next.isoformat()}, "statements": statements, "test_mode": True}
