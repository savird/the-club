"""Live texting bridge: people text Val, and she answers as herself.

Two ways to carry the texts (NORA_SMS_PROVIDER):
  imessage (default)  Messages on this Mac; it reads chat.db and sends with AppleScript.
  twilio              Twilio SMS (twilio_sms.py); incoming texts arrive on a webhook.
  sendblue            iMessage through Sendblue (sendblue_sms.py); incoming messages arrive on a webhook.

Run on the Mac that plays Val (Messages signed in, Full Disk Access for the terminal):
    npm run val-sms

Who can text: anyone with a Val account, from the mobile number on it. They shop as themselves
and share their cart with the website in real time. Numbers in NORA_SMS_ALLOW may text too, but without an account they're only told how to join. Everyone else is ignored.

What it reads: only messages that arrive after the bridge starts, only from allowed numbers, and
only in one-to-one threads (group chats are skipped). Nothing else in Messages is read.
Conversations live in memory only and are gone when the bridge stops.
"""
import asyncio
import datetime as dt
import json
import logging
import os
import time
import re
import subprocess
from typing import Any, AsyncIterator, Callable

from app.store import accounts
from app.store import admins
from app.store import cart_store
from app.store import join_text
from app.store import kv
from app.store import orders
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
POLL_SECONDS = 1.5
TYPING_SECONDS = 1.0  # a short pause before each bubble so it reads like someone typing

SETTINGS = config.load("settings.json")

TurnFn = Callable[..., AsyncIterator[str]]

state: dict[str, Any] = {
    "active": False, "since_rowid": 0, "replies": 0, "orders": 0, "error": None,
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


THREAD_KEY = "club:sms:thread:"
THREAD_TTL = 60 * 60 * 24 * 14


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


def _allowed(handle: str) -> bool:
    """May Val answer this number? A store error is raised, so a text is never dropped as a stranger's."""
    listed = handle.lower() in {a.lower() for a in ALLOW} if "@" in handle else _digits(handle) in {_digits(a) for a in ALLOW if "@" not in a}
    return listed or accounts.by_phone(handle) is not None or admins.get(handle, strict=True) is not None


def join_text_needed() -> bool:
    """Joining takes a text from their number wherever Val can get one: on the live site, and in rehearsals given a number."""
    return bool(NORA_NUMBER) and (state["active"] or DRY_RUN)


def look_for_join_text(phone: str) -> None:
    """Sendblue doesn't always deliver a text, so while someone waits to finish joining, ask it (every few seconds at most)."""
    if not HOSTED or not state["active"] or not kv.claim("club:sms:look", 4):
        return
    since = join_text.expect(phone)["since"]
    try:
        for m in sendblue_sms.recent_inbound(25):
            sender = m.get("from_number") or m.get("number") or ""
            if _digits(sender) == _digits(phone) and dt.datetime.fromisoformat(m["date_sent"].replace("Z", "+00:00")).timestamp() >= since - 60:
                join_text.heard(sender)
    except (RuntimeError, OSError, KeyError, ValueError, AttributeError) as ex:
        log.warning("couldn't look for a joining text: %s", ex)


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
    for a in [*ALLOW, *(m["phone"] for m in accounts.recent(500)), *(f"+1{a['phone']}" for a in admins.all_admins())]:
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


async def _place_order(me: dict, plan: dict) -> list[str]:
    """Place what's in their cart. Raises ordering.Refused, with nothing placed and the cart as it was."""
    from app.channels import ezepay, ordering  # they import this module

    cart = cart_store.lines(me["id"])
    day = plan.get("day") or "Today"
    window = plan.get("window") or SETTINGS["delivery_slots"][day][-1]
    where = accounts.address(me, plan.get("address"))
    if not where:
        raise ordering.Refused("There's no delivery address on your account yet.")
    if SOURCE != "sms":  # a rehearsal checks the same rules, but never reaches the delivery board
        if why := ordering.refusal(cart, plan.get("promo") or ""):
            raise ordering.Refused(why)
        amounts = shop.order_totals(cart, code=plan.get("promo"))
        o = {"id": "VL-00000", "lines": cart, "total": amounts["total"], "promo": amounts["promo"], "key": "rehearsal"}
    else:
        o = await ordering.place(me, cart, source="sms", day=day, slot=window, address=where, code=plan.get("promo") or "")
    state["orders"] += 1
    n = sum(l["qty"] for l in o["lines"])
    path = f"/orders/{o['id']}"
    cart_store.order_placed(me["id"], {"id": o["id"], "items": n, "total": o["total"], "day": day, "window": window, "to": where["label"], "path": path}, source=SOURCE)
    out = [f"Order {o['id']} is placed: {n} item{'s' if n != 1 else ''}, {ordering.total_words(o)}. "
           f"Arriving {day.lower()} {window} at {where['line'].split(',')[0]}.",
           "Your driver will check your ID at the door."]
    if SOURCE == "sms" and not o["promo"] and (sess := ezepay.create_session(o["id"], "text", path)):
        # eZePay text-to-pay: the order goes to a driver once it's paid
        out.append(f"To pay ${o['total']:.2f} by bank with eZePay, tap: {_link_base()}/pay/ezepay/{sess['id']}")
    if _link_base():
        out.append(_track_link(o))
    return out


def _track_link(o: dict) -> str:
    """The order's page. The link carries its own key, so it opens on the phone it was texted to without signing in."""
    return f"{_link_base()}/orders/{o['id']}?k={o['key']}" if o.get("key") else f"{_link_base()}/orders/{o['id']}"


class _Connected:
    """run_turn checks for a dropped browser; a text thread never drops."""
    async def is_disconnected(self) -> bool:
        return False


_WORDS = {"one": 1, "two": 2, "three": 3, "four": 4, "five": 5}
_BARE = re.compile(r"([1-5]|one|two|three|four|five)[\s.!]*", re.I)
_STARS = re.compile(r"([1-5]|one|two|three|four|five)\s*(?:/\s*5|out of (?:5|five)|of 5|-?\s*stars?)(?![\w/])[\s.,!:;-]*(.*)", re.I | re.S)
_THANKS = re.compile(r"(thanks?( you)?( so much)?|thx|ty|ok(ay)?|great|awesome|perfect|got it)[\s.!]*", re.I)
_EMOJI = re.compile(r"((?:[⭐🌟★]\ufe0f?\s*){1,5})")


def _stars(text: str, asked_last: bool) -> tuple[int, str] | None:
    """The rating in a text, as (stars, comment). A number alone counts only until the chat moves on
    from the question: later in a chat, "2" can mean the second pick or two of something."""
    text = text.strip()
    if m := _EMOJI.fullmatch(text):
        return len(re.findall("[⭐🌟★]", m[1])), ""
    m = _STARS.fullmatch(text) or (_BARE.fullmatch(text) if asked_last else None)
    if not m:
        return None
    n = m[1].lower()
    return _WORDS.get(n) or int(n), (m[2] or "").strip()[:500] if m.re is _STARS else ""


def _rate_by_text(handle: str, text: str) -> str | None:
    """They answered "how did your driver do?": save it on the order, as the website does, and return Val's
    thanks. None: this text isn't a rating, so Val answers it."""
    thread, me = _load_thread(handle), accounts.by_phone(handle)
    ask = thread.get("rate")
    if not ask or not me:
        return None
    got = _stars(text, ask["asked_last"])
    o = orders.get(ask["order"])
    if not got or not o or o.get("member") != me["id"] or o["status"] != "delivered":
        if ask["asked_last"] and not _THANKS.fullmatch(text.strip()):
            ask["asked_last"] = False  # the chat moves on, so a number alone isn't a rating any more
            _save_thread(handle, thread)
        return None
    driver = o.get("driver") or {}
    if o.get("rating"):
        said = f"You already rated this delivery {o['rating']['stars']} out of 5. Thank you!"
    else:
        o = orders.set_rating(o["id"], {"stars": got[0], "comment": got[1], "driver": driver.get("id")}) or o
        said = f"Thank you! I saved {o['rating']['stars']} out of 5 for {driver['name'].split()[0] if driver.get('name') else 'your driver'}."
    thread.pop("rate")
    thread["sent_first"] = f'they rated the delivery of order {o["id"]}, and you texted: "{said}"'
    _save_thread(handle, thread)
    return said


async def _reply(handle: str, text: str) -> None:
    from app.agent.turn import ChatRequest  # imported here: turn imports tools, which import this package
    from app.channels import ordering

    me = accounts.by_phone(handle)
    if not me:
        return
    mid = me["id"]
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
    if order_plan and cart_store.lines(mid):
        try:
            placed = await _place_order(accounts.get(mid) or me, order_plan)
        except ordering.Refused as ex:
            msg = f"I couldn't place the order. {ex} Your cart is still here."
            await _say(handle, msg)
            thread = _load_thread(handle)
            thread["sent_first"] = f'after your last reply, the order was NOT placed and the cart is unchanged. You texted: "{msg}"'
            _save_thread(handle, thread)
            return
        for line in placed:
            await _say(handle, line)


DAILY_REPLIES = int(os.getenv("NORA_SMS_DAILY_REPLIES", "200"))  # hosted: per number per day


async def _handle(handle: str, texts: list[str]) -> None:
    from app.channels import admin_text  # its commands import this module

    # An approved admin number in admin mode gets staff controls; everything else is a customer's text.
    shopping = []
    for t in texts:
        answer = await admin_text.route(handle, t)
        if answer is None and not shopping and (thanks := _rate_by_text(handle, t)):
            answer = [thanks]
        if answer is None:
            shopping.append(t)
            continue
        for line in answer:
            await _say(handle, line)
    texts = shopping
    if not texts:
        return
    if not accounts.by_phone(handle):
        if admins.get(handle):
            await _say(handle, "This number isn't on a member account, so I can't shop with you here. Text admin for team controls.")
        elif _link_base():
            await _say(handle, f"This number isn't on a Val account yet. Join here, then text me: {_link_base()}/join")
        return
    if HOSTED:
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


def _log_in(handle: str, texts: list[str]) -> None:
    from app.channels import admin_text

    log.info("from %s: %s", handle, "(from the team)" if admin_text.is_staff(handle) else " / ".join(texts))  # theirs can hold a PIN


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
                        log.warning("ignored a text from %s (no account has that number)", handle)
            while _inbox and not _inbox.empty():
                handle, msg = _inbox.get_nowait()
                batch.setdefault(handle, []).append(msg)
            # Several texts that arrive while Val is thinking get one answer, not one each.
            for handle, texts in batch.items():
                _log_in(handle, texts)
                try:
                    await _handle(handle, texts)
                except Exception as ex:
                    log.exception("reply failed")
                    state["error"] = str(ex)
                    await _sorry(handle)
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
    """Forget every conversation (between rehearsals)."""
    state["threads"].clear()
    state["replies"] = 0
    state["orders"] = 0  # every rehearsal starts at the same order number
    state["outbox"] = []
    return status()


def _between(o: dict) -> str:
    a, b = (dt.datetime.fromtimestamp(t, dt.timezone(dt.timedelta(hours=-7))) for t in o["route"]["between"])
    return f"{a:%-I:%M %p} and {b:%-I:%M %p}"


def _order_text(o: dict, status: str, first: str) -> str | None:
    """What Val texts when the Val team moves a delivery along. None: nothing to say for this step."""
    oid, d = o["id"], o.get("driver") or {}
    where = o.get("address_label") or "your address"
    link = f" Track it here: {_track_link(o)}" if _link_base() else ""
    if status == "packed":
        return f"Hi {first}, it's {config.load('persona.json')['name']}. Your order {oid} is packed and waiting for a driver. I'll text you when it's on the way."
    if status == "route":
        return f"Hi {first}, it's {config.load('persona.json')['name']}. Your order {oid} should arrive between {_between(o)}. Have your ID ready: I'll text you when it's on the way.{link}"
    if status == "out":
        car = f" in a {d['vehicle']} ({d['plate']})" if d.get("vehicle") else ""
        who = f"{d['name']} is bringing it{car}" if d.get("name") else "Your driver is on the way"
        return f"Hi {first}, your order {oid} is out for delivery to {where}. {who} and will check your ID at the door.{link}"
    if status == "delivered":
        who = d["name"].split()[0] if d.get("name") else "your driver"
        web = f" Or rate on the site: {_track_link(o)}" if _link_base() else ""
        return f"Your order {oid} was delivered. Enjoy, {first}! How did {who} do? Reply with a number from 1 to 5 stars (5 is best).{web}"
    if status == "canceled":
        if orders.payable(o):  # paid (or no payment on record): don't claim they weren't charged
            return f"Hi {first}, your order {oid} was canceled. Text me with any questions about your payment, or to place it again."
        return f"Hi {first}, your order {oid} was canceled and you haven't been charged. Text me if you'd like to place it again."
    return None


async def notify_order(o: dict, status: str) -> dict:
    """Text the member that their delivery moved (the admin's Deliveries board calls this)."""
    mid = o.get("member")
    m = accounts.get(mid)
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
    if status == "delivered":
        thread["rate"] = {"order": o["id"], "asked_last": True}
    _save_thread(handle, thread)
    return {"sent": True, "to": m["phone"], "text": text, "dry_run": DRY_RUN}


async def pass_on(o: dict, driver: str, said: str) -> bool:
    """Text the member what their driver wrote, with the link to answer. Replies by text still go to Val."""
    m = accounts.get(o.get("member"))
    if not m or len(_digits(m.get("phone", ""))) != 10:
        return False
    link = f" Reply to {driver} here: {_track_link(o)}#messages" if _link_base() else f" Reply to {driver} on your order page."
    handle = f"+1{_digits(m['phone'])}"
    try:
        await asyncio.to_thread(_send, handle, f'{driver}, your Val driver for order {o["id"]}: "{said}"{link}')
    except Exception as ex:
        log.warning("couldn't pass on a driver's message about %s: %s", o["id"], ex)
        return False
    thread = _load_thread(handle)
    thread["sent_first"] = (f'you passed on a message from {driver}, the driver bringing order {o["id"]}: "{said}". '
                            "A text to you doesn't reach the driver; the order page you linked does")
    _save_thread(handle, thread)
    return True


async def admin_checkout(mid: str, day: str, window: str, address: str = "", address_line: str = "", promo: str = "", notify: bool = True) -> dict:
    """The Val team checks out a member's cart for them (admin). The same rules as the website: a promo code
    while no bank is connected, the limits, the service fee and tax. The cart empties and the order lands on
    the board. `address` is a saved one's id or label; `address_line` is one they gave on the phone."""
    from app.channels import ordering  # it imports this module

    m = accounts.get(mid)
    if not m:
        raise ValueError("No such member.")
    where = {"label": address_line.split(",")[0][:40], "line": address_line} if address_line.strip() else accounts.address(m, address)
    if not where:
        raise ValueError("There's no delivery address on their account. Ask them for one and type it in.")
    slots = SETTINGS["delivery_slots"]
    day = day if day in slots else "Today"
    window = window if window in slots[day] else slots[day][-1]
    try:
        o = await ordering.place(m, cart_store.lines(mid), source="admin", day=day, slot=window, address=where, code=promo)
    except ordering.Refused as ex:
        raise ValueError(str(ex)) from None
    total, n = o["total"], sum(l["qty"] for l in o["lines"])
    if not o["promo"]:  # a bank is connected: the team charges the account they enrolled with eZePay (a CSR payment)
        from app.channels import ezepay

        try:
            ezepay.pay_with_enrolled(o["id"], "team")
            o = orders.get(o["id"]) or o
        except ValueError as ex:
            log.warning("eZePay team payment for %s: %s", o["id"], ex)
    cart_store.order_placed(
        mid, {"id": o["id"], "items": n, "total": total, "day": day, "window": window, "to": where["label"], "path": f"/orders/{o['id']}"}, source="admin",
    )
    texted: dict = {"sent": False, "reason": "Texting was off for this order."}
    if notify and len(_digits(m.get("phone", ""))) == 10:
        handle = f"+1{_digits(m['phone'])}"
        text = (
            f"Hi {m['first']}, it's {config.load('persona.json')['name']}. The Val team placed order {o['id']} for you: "
            f"{n} item{'s' if n != 1 else ''}, {ordering.total_words(o)}. "
            f"Arriving {day.lower()} {window} at {where['label']}."
            + (f" {_track_link(o)}" if _link_base() else "")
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


async def _sorry(handle: str) -> None:
    """Something broke while answering. Silence would leave them, or the team, thinking it was done."""
    try:
        await _say(handle, "Sorry, something went wrong on my side and I may not have finished that. Please try again in a minute.")
    except Exception:
        log.exception("couldn't even say sorry")


async def handle_incoming(turn: TurnFn, handle: str, text: str, message_id: str = "") -> bool:
    """Hosted: answer one incoming text in this request. Each text is answered once (webhook and
    catch-up both mark it), and texts that arrive while Val is answering the same person are
    queued and answered together by whoever holds that person's lock."""
    global _turn
    _turn = turn
    text = (text or "").strip()
    if handle:
        join_text.heard(handle)
    if not text or not handle:
        return False
    seen = f"club:sms:seen:{message_id}"
    if message_id and not kv.claim(seen, 60 * 60 * 24 * 3):
        return False  # already answered (the other path got it first)
    who = _digits(handle) or handle.lower()
    inbox, lock = f"club:sms:inbox:{who}", f"club:sms:lock:{who}"
    try:
        if not _allowed(handle):
            log.info("ignored a text from a number without an account")
            return False
        kv.push(inbox, text[:2000], 600)
    except kv.Unavailable:
        if message_id:
            kv.delete(seen)  # not answered after all: the catch-up tries it again
        raise
    while kv.claim(lock, 240):
        try:
            while texts := kv.pop_all(inbox):
                _log_in(handle, texts)
                try:
                    await _handle(handle, texts)
                except Exception as ex:
                    log.exception("reply failed")
                    state["error"] = str(ex)
                    await _sorry(handle)
        finally:
            kv.delete(lock)
        if not kv.length(inbox):  # one that slipped in as the lock was released
            break
    return True


async def catch_up(turn: TurnFn, max_age_s: int = 30 * 60) -> int:
    """Hosted: answer recent texts Sendblue never delivered to the webhook (runs every 15 minutes)."""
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
    join_text.heard(handle)
    if message_id:
        if message_id in _seen or not kv.claim(f"club:sms:seen:{message_id}", 60 * 60 * 24 * 3):
            return False  # the service sent it twice
        _seen.add(message_id)
    if not _allowed(handle):
        log.info("ignored a text from %s (no account has that number)", handle)
        return False
    _inbox.put_nowait((handle, text.strip()[:2000]))
    return True


def inject(handle: str, text: str) -> None:
    """Dry run only: pretend `handle` texted `text`."""
    if not DRY_RUN:
        raise RuntimeError("inject works only with NORA_SMS_DRY_RUN=1")
    join_text.heard(handle)
    if not _allowed(handle):
        raise RuntimeError(f"{handle} is not allowed to text Val (no account has it, and it isn't in NORA_SMS_ALLOW)")
    if not state["active"]:
        raise RuntimeError("The bridge isn't running.")
    _inbox.put_nowait((handle, text))


if HOSTED:
    state["active"] = sendblue_sms.configured() and not DRY_RUN


def status() -> dict:
    return {
        "active": state["active"], "dry_run": DRY_RUN, "provider": PROVIDER, "nora_number": NORA_NUMBER,
        **({"inbound": WEBHOOK.inbound} if WEBHOOK else {}),
        "allow": ALLOW, "hosted": HOSTED, "public_url": state["public_url"], "link_url": _link_base(),
        "replies": state["replies"], "max_replies": MAX_REPLIES, "threads": len(state["threads"]),
        "orders": state["orders"], "error": state["error"], **({"outbox": state["outbox"]} if DRY_RUN else {}),
    }
