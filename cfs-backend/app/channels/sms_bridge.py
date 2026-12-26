"""Live texting bridge: people text Val, and she answers as herself.

Two ways to carry the texts (NORA_SMS_PROVIDER):
  imessage (default)  Messages on this Mac; it reads chat.db and sends with AppleScript.
  twilio              Twilio SMS (twilio_sms.py); incoming texts arrive on a webhook.
  sendblue            iMessage through Sendblue (sendblue_sms.py); incoming messages arrive on a webhook.

Run on the Mac that plays Val (Messages signed in, Full Disk Access for the terminal):
    npm run val-sms

Who can text: each demo member's mobile (members.json), numbers in NORA_SMS_ALLOW, and any number
a member registers when they join on the website. A text from a member's mobile shops as that
member and shares their cart with the website in real time; other allowed numbers shop as the
first member.

What it reads: only messages that arrive after the bridge starts, only from allowed numbers, and
only in one-to-one threads (group chats are skipped). Nothing else in Messages is read.
Conversations and registrations live in memory only and are gone when the bridge stops.
"""
import asyncio
import json
import logging
import os
import time
import re
import subprocess
from typing import Any, AsyncIterator, Callable
from urllib.parse import quote

from app.store import admins
from app.store import cart_store
from app.store import kv
from app.store import orders
from app.store import pilot
from app.core import config
from app.agent import shop
from app.channels import sendblue_sms
from app.channels import twilio_sms
from app.channels.imessage import CHAT_DB, SEND, _decode_body, _query

log = logging.getLogger("val.sms")

ALLOW = [n.strip() for n in os.getenv("NORA_SMS_ALLOW", "").split(",") if n.strip()]
_p = os.getenv("NORA_SMS_PROVIDER", "").strip().lower()
PROVIDER = _p if _p in ("twilio", "sendblue") else "imessage"
# Hosted on Vercel with Sendblue: no loop and no Mac. Each text arrives on the webhook (or the
# every-15-minutes catch-up) and is answered in that request; conversations, registered numbers and
# "already answered" markers live in the shared store, so every instance sees the same threads.
HOSTED = os.getenv("VERCEL") == "1" and _p == "sendblue"
WEBHOOK = {"twilio": twilio_sms, "sendblue": sendblue_sms}.get(PROVIDER)  # providers that deliver by webhook
# Shown on the site: "Text Val at ...". With Twilio or Sendblue it's that service's number.
NORA_NUMBER = (WEBHOOK.FROM if WEBHOOK else "") or os.getenv("NORA_SMS_NUMBER", "").strip()
DRY_RUN = os.getenv("NORA_SMS_DRY_RUN", "") == "1"
# Testing guard: when set (comma-separated numbers), Val texts these numbers and nobody else.
# Every outgoing text and typing bubble checks it, whatever triggered the text.
SEND_ONLY = {re.sub(r"\D", "", n)[-10:] for n in os.getenv("NORA_SMS_SEND_ONLY", "").split(",") if re.sub(r"\D", "", n)}


def _may_text(handle: str) -> bool:
    return not SEND_ONLY or re.sub(r"\D", "", handle)[-10:] in SEND_ONLY
# With Sendblue, the live site owns texting so it works whether or not this Mac is running.
# A local agent only answers texts (and takes over Sendblue's webhook) when this is set.
LOCAL_TEXTING = os.getenv("NORA_LOCAL_TEXTING", "") == "1"
PROD_URL = f"https://{os.getenv('VERCEL_PROJECT_PRODUCTION_URL')}" if os.getenv("VERCEL_PROJECT_PRODUCTION_URL") else ""  # print replies instead of texting (for testing)
# Cart changes from real texts are tagged "sms" and the website announces them. Rehearsal texts
# (dry run) get a different tag so the website never shows a text that didn't really happen.
SOURCE = "sms-rehearsal" if DRY_RUN else "sms"
MAX_REPLIES = int(os.getenv("NORA_SMS_MAX_REPLIES", "60"))  # per bridge run; a runaway stops here
MAX_REGISTERED = 10
POLL_SECONDS = 1.5
TYPING_SECONDS = 1.0  # a short pause before each bubble so it reads like someone typing

SCRIPT = config.load("imessage-script.json")
SETTINGS = config.load("settings.json")
ADDRESSES = {a["id"]: a for a in config.load("member.json")["addresses"]}

TurnFn = Callable[..., AsyncIterator[str]]

state: dict[str, Any] = {
    "active": False, "since_rowid": 0, "replies": 0, "orders": 0, "error": None,
    "registered": [],  # phone numbers added from the website's join flow
    "public_url": os.getenv("NORA_PUBLIC_URL", "").rstrip("/"),  # links in texts; learned from the site if unset
    "threads": {},  # handle -> {"history": [...]}
    "outbox": [],   # dry run: what would have been texted
}
# Where product and order links in texts point. Defaults to the address the site is reached at,
# but can be the online shop (e.g. https://the-club-8lz9.vercel.app) while texting runs on this Mac.
LINK_URL = os.getenv("NORA_LINK_URL", "").strip().rstrip("/")


def _link_base() -> str:
    return LINK_URL or state["public_url"]


_seen: set[str] = set()  # Sendblue message handles already handled (webhook and polling both deliver)
_task: asyncio.Task | None = None
_turn: TurnFn | None = None
_inbox: asyncio.Queue | None = None


def _digits(n: str) -> str:
    return re.sub(r"\D", "", n)[-10:]


REG_KEY = "club:sms:registered"
THREAD_KEY = "club:sms:thread:"
THREAD_TTL = 60 * 60 * 24 * 14


def _registered() -> list[str]:
    return (kv.get(REG_KEY) or []) if HOSTED else state["registered"]


def _tkey(handle: str) -> str:
    return THREAD_KEY + (_digits(handle) or handle.lower())


def _load_thread(handle: str) -> dict:
    if HOSTED:
        return kv.get(_tkey(handle)) or {"history": []}
    return state["threads"].setdefault(handle, {"history": []})


def _save_thread(handle: str, thread: dict) -> None:
    if HOSTED:
        thread["history"] = _trimmed(thread["history"], 120)  # the store keeps values small
        kv.put(_tkey(handle), thread, THREAD_TTL)


def _customer_list() -> list[str]:
    return [*(m["phone"] for m in shop.MEMBERS.values() if m.get("phone")), *ALLOW, *_registered()]


def _allowed_list() -> list[str]:
    return [*_customer_list(), *(f"+1{a['phone']}" for a in admins.all_admins())]


def _member_of(handle: str) -> str:
    """Which member a texting number shops as."""
    return shop.member_for_phone(handle) or shop.DEFAULT_MEMBER


def _allowed(handle: str) -> bool:
    return _is_customer(handle) or admins.get(handle) is not None


def _is_customer(handle: str) -> bool:
    allow = _customer_list()
    if "@" in handle:
        return handle.lower() in {a.lower() for a in allow}
    return len(_digits(handle)) == 10 and _digits(handle) in {_digits(a) for a in allow if "@" not in a}


def register(phone: str) -> dict:
    """A member gave this number when joining: let it text Val as them."""
    d = _digits(phone)
    if len(d) != 10:
        raise ValueError("Enter a 10-digit US mobile number.")
    if d not in {_digits(a) for a in _customer_list() if "@" not in a}:
        reg = _registered()
        if len(reg) >= MAX_REGISTERED:
            reg.pop(0)
        reg.append(f"+1{d}")
        if HOSTED:
            kv.put(REG_KEY, reg, 60 * 60 * 24 * 90)
        log.warning("registered %s to text Val", f"+1{d}")
    return status()


def learn_public_url(origin: str) -> None:
    """The site tells us the address people reach it at, so links in texts open on a phone."""
    origin = origin.rstrip("/")
    if os.getenv("NORA_PUBLIC_URL") or not origin.startswith("https://"):
        return
    state["public_url"] = origin
    if WEBHOOK and state["active"] and not DRY_RUN and _may_own_webhook(origin):
        if HOSTED and time.time() - _webhook_checked[0] > 60:
            # an old deployment may have moved it; re-check with Sendblue about once a minute
            _webhook_checked[0] = time.time()
            sendblue_sms._registered = None
        WEBHOOK.point_webhook(origin)


_webhook_checked = [0.0]


def _may_own_webhook(origin: str) -> bool:
    """Only the main domain may receive Sendblue's texts. Previews and per-deployment links sit
    behind Vercel's login, so pointing Sendblue there silently drops every text."""
    if HOSTED:
        return os.getenv("VERCEL_ENV") == "production" and bool(PROD_URL) and origin.rstrip("/") == PROD_URL
    return PROVIDER != "sendblue" or LOCAL_TEXTING


def keep_webhook_on_main_domain() -> None:
    """Hosted: put Sendblue back on the main domain if anything moved it (runs with the catch-up)."""
    if HOSTED and PROD_URL and not DRY_RUN and sendblue_sms.configured():
        sendblue_sms._registered = None  # re-check with Sendblue instead of trusting this instance's memory
        sendblue_sms.point_webhook(PROD_URL)


def _send(handle: str, text: str) -> None:
    text = text.strip()
    if not text:
        return
    if not _may_text(handle):
        raise RuntimeError("Not sent: testing is limited to NORA_SMS_SEND_ONLY.")
    if DRY_RUN:
        state["outbox"].append({"to": handle, "text": text})
        log.info("[dry run] to %s: %s", handle, text)
        return
    if WEBHOOK:
        WEBHOOK.send(handle, text)
        return
    r = subprocess.run(["osascript", "-e", SEND, handle, text], capture_output=True, text=True, timeout=30)
    if r.returncode != 0:
        raise RuntimeError(r.stderr.strip() or "Messages could not send the text.")


async def _say(handle: str, text: str) -> None:
    if not text.strip():
        return
    if PROVIDER == "sendblue" and not DRY_RUN and _may_text(handle):
        await asyncio.to_thread(sendblue_sms.typing, handle)
    await asyncio.sleep(TYPING_SECONDS)
    await asyncio.to_thread(_send, handle, text)


def _latest_rowid() -> int:
    return _query("SELECT IFNULL(MAX(ROWID), 0) FROM message", ())[0][0]


def _new_messages() -> list[tuple[str, str]]:
    """(handle, text) for new incoming one-to-one messages from allowed senders only."""
    clauses, args = [], [state["since_rowid"]]
    for a in _allowed_list():
        if "@" in a:
            clauses.append("h.id = ? COLLATE NOCASE")
            args.append(a)
        else:
            clauses.append("h.id LIKE ?")
            args.append(f"%{_digits(a)}")
    if not clauses:
        state["since_rowid"] = _latest_rowid()  # nobody to listen to yet; never look back later
        return []
    rows = _query(
        f"""SELECT m.ROWID, m.text, m.attributedBody, h.id FROM message m
            JOIN handle h ON m.handle_id = h.ROWID
            WHERE m.ROWID > ? AND m.is_from_me = 0 AND m.cache_roomnames IS NULL
              AND ({' OR '.join(clauses)})
            ORDER BY m.ROWID""",
        tuple(args),
    )
    out = []
    for rowid, text, body, handle in rows:
        state["since_rowid"] = max(state["since_rowid"], rowid)
        msg = (text or _decode_body(body)).strip()
        if msg and _allowed(handle):
            out.append((handle, msg))
    return out


def _picks_bubbles(picks: list[dict]) -> list[str]:
    """A numbered list, then (when the shop has a public address) one link per pick, alone in its
    own bubble so iMessage turns it into a preview card with the photo."""
    lines, links = [], []
    for i, pk in enumerate(picks, 1):
        p = shop.BY_ID.get(pk["id"])
        if p:
            lines.append(f"{i}. {p['name']} ({p['format']}), ${p['member_price']:.2f}. {pk['reason'].strip()}")
            if _link_base():
                links.append(f"{_link_base()}/shop/{p['id']}")
    return ["\n".join(lines), *links]


def _trimmed(history: list[dict], keep: int = 240) -> list[dict]:
    """Drop the oldest turns, cutting only where a new text from the person begins."""
    if len(history) <= keep:
        return history
    for i in range(len(history) - keep, len(history)):
        m = history[i]
        if m["role"] == "user" and isinstance(m["content"], str):
            return history[i:]
    return []


async def _place_order(mid: str, plan: dict) -> list[str]:
    cart = cart_store.lines(mid)
    view = shop.cart_view(cart)
    total = shop.money(view["subtotal"] * (1 + SETTINGS["tax_rate"]))
    oid = orders.new_id()
    state["orders"] += 1
    day = plan.get("day") or "Today"
    window = plan.get("window") or SETTINGS["delivery_slots"][day][-1]
    where = ADDRESSES.get(plan.get("address") or "home", ADDRESSES["home"])
    n = view["item_count"]
    path = f"/orders/{oid}?window={quote(f'{day} {window}')}&to={quote(where['label'])}"
    if SOURCE == "sms":  # rehearsal orders never reach the delivery board
        from app.channels import delivery  # imports this module

        await delivery.dispatch(pilot.place({"id": oid, "member": mid, "source": "sms", "day": day, "slot": window, "lines": cart,
                                             "address_label": where["label"], "address_line": where["line"], "total": total,
                                             "payment": {"status": "awaiting", "channel": "text"}}))
    cart_store.order_placed(
        mid,
        {"id": oid, "items": n, "total": total, "day": day, "window": window, "to": where["label"], "path": path},
        source=SOURCE,
    )
    first = (
        f"Order {oid} is placed: {n} item{'s' if n != 1 else ''}, ${total:.2f} with tax, free delivery. "
        f"Arriving {day.lower()} {window} at {where['label'].lower()}, {where['line'].split(',')[0]}."
    )
    second = f"{SCRIPT['driver']} will bring it and check your ID at the door."
    out = [first, second]
    if SOURCE == "sms":
        # eZePay text-to-pay: the order goes to a driver once it's paid
        from app.channels import ezepay

        sess = ezepay.create_session(oid, "text", f"/orders/{oid}")
        if sess:
            out.append(f"To pay ${total:.2f} by bank with eZePay, tap: {_link_base()}/pay/ezepay/{sess['id']}")
    if _link_base():
        out.append(f"{_link_base()}{path}")
    return out


class _Connected:
    """run_turn checks for a dropped browser; a text thread never drops."""
    async def is_disconnected(self) -> bool:
        return False


async def _reply(handle: str, text: str) -> None:
    from app.agent.turn import ChatRequest  # imported here: turn imports tools, which import this package

    mid = _member_of(handle)
    thread = _load_thread(handle)
    sent_first = thread.pop("sent_first", None)  # a text Val sent first (weekly picks), so "1" or "2" makes sense
    if sent_first:
        text = f"(Earlier you texted them first: {sent_first}) {text}"
    if _link_base():
        # Links aren't typed by Val: show_products sends one tappable link (with photo) per pick.
        text = (
            "(Product links work by text: every show_products pick is followed by its own link with a photo. "
            "If they ask for links, call show_products with the items they mean; don't type URLs yourself.) " + text
        )
    req = ChatRequest(
        history=_trimmed(thread["history"]),
        message=text[:2000], channel="phone", cart=cart_store.lines(mid), account="member", member_id=mid,
    )
    buf: list[str] = []
    picks: list[dict] = []  # sent right after Val's next line, so the list follows her intro
    order_plan: dict | None = None

    async def flush(final: bool = False) -> None:
        chunk = "".join(buf).strip()
        buf.clear()
        if chunk:
            await _say(handle, chunk)
        if picks and (chunk or final):
            for b in _picks_bubbles(picks):
                await _say(handle, b)
            picks.clear()

    async for raw in _turn(req, _Connected()):
        e = json.loads(raw)
        t = e.get("t")
        if t == "text":
            buf.append(e["d"])
        elif t == "turn":
            await flush()
        elif t == "products":
            await flush()
            picks[:] = e["picks"]
        elif t == "cart":
            cart_store.apply(mid, e["op"], e["id"], e.get("qty", 0), source=SOURCE)  # the website sees it within a second
        elif t == "checkout" and e.get("pay"):
            order_plan = e
        elif t == "error":
            buf.clear()
            await _say(handle, e["message"])
        elif t == "done":
            await flush(final=True)
            thread["history"].extend(e["messages"])
            _save_thread(handle, thread)
    async def not_open(why: str) -> None:
        msg = f"I couldn't place the order. {why} Your cart is still here."
        await _say(handle, msg)
        thread = _load_thread(handle)
        thread["sent_first"] = f'after your last reply, the order was NOT placed and the cart is unchanged. You texted: "{msg}"'
        _save_thread(handle, thread)

    if order_plan and cart_store.lines(mid):
        closed = pilot.problem()  # the order hours and the day's cap
        if closed:
            return await not_open(closed)
        await _say(handle, "Checking your order with the Arizona Department of Health Services…")
        await asyncio.sleep(2)  # a beat, as if the state is answering (demo: the check is Val's own rule)
        cart = cart_store.lines(mid)
        problem = shop.limit_problem(cart)
        if problem:
            msg = f"I couldn't place the order. {problem} {shop.limit_fix(cart)}"
            await _say(handle, msg)
            thread = _load_thread(handle)
            thread["sent_first"] = (
                f"after your last reply, Arizona's purchase-limit check failed, so the order was NOT placed and the cart "
                f"is unchanged. You texted: \"{msg}\" Help them get under the limit, then place it again"
            )
            _save_thread(handle, thread)
            return
        await _say(handle, "All clear.")
        try:
            placed = await _place_order(mid, order_plan)
        except pilot.Closed as ex:  # the last place went while we were checking
            return await not_open(str(ex))
        for line in placed:
            await _say(handle, line)


DAILY_REPLIES = int(os.getenv("NORA_SMS_DAILY_REPLIES", "200"))  # hosted: per number per day


async def _handle(handle: str, texts: list[str]) -> None:
    from app.channels import admin_text  # its commands import this module

    # An approved admin number in admin mode gets staff controls; everything else is a customer's text.
    shopping = []
    for t in texts:
        answer = await admin_text.route(handle, t)
        if answer is None:
            shopping.append(t)
            continue
        for line in answer:
            await _say(handle, line)
    texts = shopping
    if not texts:
        return
    if not _is_customer(handle):
        if admins.get(handle):
            await _say(handle, "This number isn't on a member account, so I can't shop with you here. Text admin for team controls.")
        return
    if HOSTED:
        import time
        n = kv.incr(f"club:sms:replies:{time.strftime('%Y%m%d')}:{_digits(handle)}", 60 * 60 * 36)
        if n > DAILY_REPLIES:
            if n == DAILY_REPLIES + 1:
                await _say(handle, "I'm going to pause here for today. Thanks for chatting with me!")
            return
        await _reply(handle, "\n".join(texts))
        return
    if state["replies"] >= MAX_REPLIES:
        if state["active"]:
            await _say(handle, "I'm going to pause here for now. Thanks for chatting with me!")
        state["active"] = False
        return
    state["replies"] += 1
    await _reply(handle, "\n".join(texts))


async def _loop() -> None:
    try:
        while state["active"]:
            batch: dict[str, list[str]] = {}
            if not DRY_RUN and PROVIDER == "imessage":
                for handle, msg in await asyncio.to_thread(_new_messages):
                    batch.setdefault(handle, []).append(msg)
            if not DRY_RUN and PROVIDER == "sendblue":
                try:
                    fresh = await asyncio.to_thread(sendblue_sms.recent_inbound)
                except Exception as ex:
                    log.warning("couldn't check Sendblue for new messages: %s", ex)
                    fresh = []
                for m in reversed(fresh):  # oldest first
                    if m["message_handle"] in _seen:
                        continue
                    _seen.add(m["message_handle"])
                    handle, text = m.get("from_number") or m.get("number") or "", (m.get("content") or "").strip()
                    if text and _allowed(handle):
                        batch.setdefault(handle, []).append(text[:2000])
                    elif text:
                        log.warning("ignored a text from %s (not a member or registered)", handle)
            while _inbox and not _inbox.empty():
                handle, msg = _inbox.get_nowait()
                batch.setdefault(handle, []).append(msg)
            # Several texts that arrive while Val is thinking get one answer, not one each.
            for handle, texts in batch.items():
                log.info("from %s: %s", handle, " / ".join(texts))
                try:
                    await _handle(handle, texts)
                except Exception as ex:
                    log.exception("reply failed")
                    state["error"] = str(ex)
            await asyncio.sleep(3.0 if PROVIDER == "sendblue" else POLL_SECONDS)  # go easy on Sendblue's API
    except asyncio.CancelledError:
        pass
    except Exception as ex:
        log.exception("sms bridge stopped")
        state["error"] = str(ex)
    finally:
        state["active"] = False


def start(turn: TurnFn) -> dict:
    """Begin listening. Only messages newer than this moment are ever read."""
    global _task, _turn, _inbox
    stop()
    _turn = turn
    _inbox = asyncio.Queue()
    if PROVIDER == "sendblue" and not HOSTED and not LOCAL_TEXTING:
        raise RuntimeError(
            "Texting runs on the live site, so it works even when this Mac is off. "
            "Set NORA_LOCAL_TEXTING=1 to answer texts from this Mac instead."
        )
    state.update(active=True, replies=0, error=None, outbox=[])
    if WEBHOOK and not DRY_RUN:
        if not WEBHOOK.configured():
            state["active"] = False
            raise RuntimeError(
                "Twilio isn't set up: TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_FROM_NUMBER are needed."
                if PROVIDER == "twilio" else
                "Sendblue isn't set up: SENDBLUE_API_KEY_ID, SENDBLUE_API_SECRET and SENDBLUE_FROM_NUMBER are needed."
            )
        if state["public_url"]:
            WEBHOOK.point_webhook(state["public_url"])
        if PROVIDER == "sendblue":
            # only messages that arrive from now on; anything older is already history
            try:
                _seen.update(m["message_handle"] for m in sendblue_sms.recent_inbound(50))
            except Exception as ex:
                log.warning("couldn't read Sendblue's recent messages: %s", ex)
    elif not DRY_RUN:
        try:
            state["since_rowid"] = _latest_rowid()
        except Exception as ex:
            state["active"] = False
            raise RuntimeError(
                f"Can't read {CHAT_DB}. Give your terminal app Full Disk Access "
                f"(System Settings > Privacy & Security > Full Disk Access), then restart it. ({ex})"
            )
    _task = asyncio.create_task(_loop())
    return status()


def stop() -> None:
    global _task
    state["active"] = False
    if _task and not _task.done():
        _task.cancel()
    _task = None


def reset() -> dict:
    """Forget every conversation, registration and the cart (between rehearsals)."""
    state["threads"].clear()
    state["registered"].clear()
    state["replies"] = 0
    state["orders"] = 0  # every rehearsal starts at the same order number
    state["outbox"] = []
    cart_store.reset()
    return status()


def _order_text(o: dict, status: str, first: str) -> str | None:
    """What Val texts when the Val team moves a delivery along. None: nothing to say for this step."""
    oid, d = o["id"], o.get("driver") or {}
    where = (o.get("address_label") or "your address").lower()
    link = f" Track it here: {_link_base()}/orders/{oid}" if _link_base() else ""
    if status == "packed":
        return f"Hi {first}, it's {config.load('persona.json')['name']}. Your order {oid} is packed and waiting for a driver. I'll text you when it's on the way."
    if status == "out":
        car = f" in a {d['vehicle']} ({d['plate']})" if d.get("vehicle") else ""
        who = f"{d['name']} is bringing it{car}" if d.get("name") else "Your driver is on the way"
        return f"Hi {first}, your order {oid} is out for delivery to {where}. {who} and will check your ID at the door.{link}"
    if status == "delivered":
        return f"Your order {oid} was delivered. Enjoy, {first}! Text me anytime to reorder."
    if status == "canceled":
        if orders.payable(o):  # paid (or no payment on record): don't claim they weren't charged
            return f"Hi {first}, your order {oid} was canceled. Text me with any questions about your payment, or to place it again."
        return f"Hi {first}, your order {oid} was canceled and you haven't been charged. Text me if you'd like to place it again."
    return None


async def notify_order(o: dict, status: str) -> dict:
    """Text the member that their delivery moved (the admin's Deliveries board calls this)."""
    mid = o.get("member")
    m = shop.MEMBERS.get(mid or "")
    if not m or len(_digits(m.get("phone", ""))) != 10:
        return {"sent": False, "reason": "No mobile number on file for this order."}
    text = _order_text(o, status, m["first"])
    if not text:
        return {"sent": False, "reason": "Nothing to text for this step."}
    handle = f"+1{_digits(m['phone'])}"
    try:
        await asyncio.to_thread(_send, handle, text)
    except Exception as ex:
        log.warning("couldn't text %s about %s: %s", handle, o["id"], ex)
        return {"sent": False, "reason": str(ex)[:200], "to": m["phone"]}
    # so a reply like "where is it?" makes sense to Val
    thread = _load_thread(handle)
    thread["sent_first"] = f'a delivery update for order {o["id"]}: "{text}"'
    _save_thread(handle, thread)
    return {"sent": True, "to": m["phone"], "text": text, "dry_run": DRY_RUN}


async def admin_checkout(mid: str, day: str, window: str, address: str, notify: bool = True) -> dict:
    """The Val team checks out a member's cart for them (admin). Same rules as checking out by text:
    Arizona's purchase limit, tax, free delivery. The cart empties and the order lands on the board."""
    m = shop.MEMBERS.get(mid)
    if not m:
        raise ValueError("No such member.")
    cart = cart_store.lines(mid)
    if not cart:
        raise ValueError("The cart is empty.")
    problem = shop.limit_problem(cart)
    if problem:
        raise ValueError(f"{problem} {shop.limit_fix(cart)}")
    slots = SETTINGS["delivery_slots"]
    day = day if day in slots else "Today"
    window = window if window in slots[day] else slots[day][-1]
    where = ADDRESSES.get(address, ADDRESSES["home"])
    view = shop.cart_view(cart)
    total = shop.money(view["subtotal"] * (1 + SETTINGS["tax_rate"]))
    n = view["item_count"]
    from app.channels import delivery  # imports this module

    try:
        o = pilot.place({"member": mid, "source": "admin", "day": day, "slot": window, "lines": cart,
                         "address_label": where["label"], "address_line": where["line"], "total": total,
                         "payment": {"status": "awaiting", "channel": "team"}})
    except pilot.Closed as ex:
        raise ValueError(str(ex))
    o = await delivery.dispatch(o)
    # the team charges the member's enrolled account through eZePay (a CSR payment)
    from app.channels import ezepay

    try:
        ezepay.pay_with_enrolled(o["id"], "team")
        o = orders.get(o["id"]) or o
    except ValueError as ex:
        log.warning("eZePay team payment for %s: %s", o["id"], ex)
    path = f"/orders/{o['id']}?window={quote(f'{day} {window}')}&to={quote(where['label'])}"
    cart_store.order_placed(
        mid, {"id": o["id"], "items": n, "total": total, "day": day, "window": window, "to": where["label"], "path": path}, source="admin",
    )
    texted: dict = {"sent": False, "reason": "Texting was off for this order."}
    if notify and len(_digits(m.get("phone", ""))) == 10:
        handle = f"+1{_digits(m['phone'])}"
        text = (
            f"Hi {m['first']}, it's {config.load('persona.json')['name']}. The Val team placed order {o['id']} for you: "
            f"{n} item{'s' if n != 1 else ''}, ${total:.2f} with tax, free delivery. "
            f"Arriving {day.lower()} {window} at {where['label'].lower()}."
            + (f" {_link_base()}{path}" if _link_base() else "")
        )
        try:
            await asyncio.to_thread(_send, handle, text)
            thread = _load_thread(handle)
            thread["sent_first"] = f'a note that the Val team placed order {o["id"]} for them: "{text}"'
            _save_thread(handle, thread)
            texted = {"sent": True, "text": text}
        except Exception as ex:
            log.warning("couldn't text %s about %s: %s", handle, o["id"], ex)
            texted = {"sent": False, "reason": str(ex)[:200]}
    return {"order": o, "texted": texted}


async def send_weekly() -> dict:
    """Val texts this week's picks to every registered number (the Friday routine, on demand)."""
    if not state["active"]:
        raise RuntimeError("Texting isn't on.")
    handles = _registered() or ALLOW
    if not handles:
        raise RuntimeError("No phone number is registered yet. Join with your mobile first.")
    picks = shop.MEMBERS[shop.DEFAULT_MEMBER].get("weekly_picks", [])
    names = ", ".join(f"{i}. {shop.BY_ID[p['id']]['name']} (id {p['id']})" for i, p in enumerate(picks, 1))
    for handle in handles[-3:]:
        await _say(handle, f"Hi {shop.member(_member_of(handle))['first']}, it's {config.load('persona.json')['name']}. Here are my picks for you this week:")
        for b in _picks_bubbles(picks):
            await _say(handle, b)
        await _say(handle, 'Reply 1 or 2 and I\'ll add it to your cart. Or text "the usual" and I\'ll set up your last order.')
        thread = _load_thread(handle)
        thread["sent_first"] = f"this week's picks, numbered {names}; and an offer to set up the usual."
        _save_thread(handle, thread)
    return {"ok": True, "sent_to": len(handles[-3:])}


async def handle_incoming(turn: TurnFn, handle: str, text: str, message_id: str = "") -> bool:
    """Hosted: answer one incoming text in this request. Each text is answered once (webhook and
    catch-up both mark it), and texts that arrive while Val is answering the same person are
    queued and answered together by whoever holds that person's lock."""
    global _turn
    _turn = turn
    text = (text or "").strip()
    if not text or not handle:
        return False
    if message_id and not kv.claim(f"club:sms:seen:{message_id}", 60 * 60 * 24 * 3):
        return False  # already answered (the other path got it first)
    if not _allowed(handle):
        log.info("ignored a text from %s (not a member or registered)", handle)
        return False
    who = _digits(handle) or handle.lower()
    inbox, lock = f"club:sms:inbox:{who}", f"club:sms:lock:{who}"
    kv.push(inbox, text[:2000], 600)
    while kv.claim(lock, 240):
        try:
            while texts := kv.pop_all(inbox):
                log.info("from %s: %s", handle, " / ".join(texts))
                try:
                    await _handle(handle, texts)
                except Exception as ex:
                    log.exception("reply failed")
                    state["error"] = str(ex)
        finally:
            kv.delete(lock)
        if not kv.length(inbox):  # one that slipped in as the lock was released
            break
    return True


async def catch_up(turn: TurnFn, max_age_s: int = 30 * 60) -> int:
    """Hosted: answer recent texts Sendblue never delivered to the webhook (runs every 15 minutes)."""
    import datetime as dt

    try:
        keep_webhook_on_main_domain()
    except Exception as ex:
        log.warning("couldn't check Sendblue's webhook: %s", ex)
    now = dt.datetime.now(dt.timezone.utc)
    n = 0
    for m in reversed(sendblue_sms.recent_inbound(25)):
        try:
            sent = dt.datetime.fromisoformat(m["date_sent"].replace("Z", "+00:00"))
        except Exception:
            continue
        if (now - sent).total_seconds() > max_age_s:
            continue
        if await handle_incoming(turn, m.get("from_number") or m.get("number") or "", m.get("content") or "", m["message_handle"]):
            n += 1
    return n


def receive_webhook(provider: str, handle: str, text: str, message_id: str = "") -> bool:
    """A text that arrived on the Twilio or Sendblue webhook. Only allowed numbers reach Val."""
    if PROVIDER != provider or not state["active"] or not _inbox or not text.strip():
        return False
    if message_id:
        if message_id in _seen:
            return False
        _seen.add(message_id)
    if not _allowed(handle):
        log.info("ignored a text from %s (not registered)", handle)
        return False
    _inbox.put_nowait((handle, text.strip()[:2000]))
    return True


def inject(handle: str, text: str) -> None:
    """Dry run only: pretend `handle` texted `text`."""
    if not DRY_RUN:
        raise RuntimeError("inject works only with NORA_SMS_DRY_RUN=1")
    if not _allowed(handle):
        raise RuntimeError(f"{handle} is not allowed to text Val (not in NORA_SMS_ALLOW or registered)")
    if not state["active"]:
        raise RuntimeError("The bridge isn't running.")
    _inbox.put_nowait((handle, text))


if HOSTED:
    state["active"] = sendblue_sms.configured() and not DRY_RUN


def status() -> dict:
    return {
        "active": state["active"], "dry_run": DRY_RUN, "provider": PROVIDER, "nora_number": NORA_NUMBER,
        **({"inbound": WEBHOOK.inbound} if WEBHOOK else {}),
        "allow": ALLOW, "registered": _registered(), "hosted": HOSTED, "public_url": state["public_url"], "link_url": _link_base(),
        "replies": state["replies"], "max_replies": MAX_REPLIES, "threads": len(state["threads"]),
        "orders": state["orders"], "error": state["error"], **({"outbox": state["outbox"]} if DRY_RUN else {}),
    }
