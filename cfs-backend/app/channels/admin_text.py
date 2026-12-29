"""Admin controls by text, on the same number customers use.

Getting in takes two things: an approved number (app/store/admins.py) and that person's PIN
(app/store/admin_pins.py). They text "admin", then the PIN. "exit" goes back to shopping, and so do 15 minutes
without a text. Anyone else who texts "admin" is a customer talking to Val: route() returns None and Val
answers as usual, with nothing to show that there's anything else.

Each text goes one of two ways, and both end in the same place, a command with its parts filled in:
  - the phrasings listed with each command (admin_commands.py, support_text.py), then
  - for anything else, Claude picks a command (admin_ai.py). It sees the text and the list of commands, never
    orders, names or notes, and it can't run anything: this file checks the role, finds the records and asks
    for a YES, the same as for a typed command.

To add a command:

    @command("packed", action="orders.pack", topic="orders", help="packed 20612: mark it packed",
             fields={"order": "the order number"}, say=[r"packed (?P<order>.+)"])
    async def packed(ctx, order=None): ...

`say` are patterns the whole text has to fit. A command calls the same function the dashboard does, and returns
a text or a list of lines (long lists are sent a page at a time). It can raise team.TeamError to answer with a
problem, ctx.pick() to ask which record was meant, and ctx.confirm() to wait for a YES. After either, it runs
again from the start with the answer, so do both before changing anything.
"""
import logging
import re
import time
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable

from app.channels import team
from app.store import admin_log, admin_pins, admins, kv

log = logging.getLogger("val.admin")

IDLE_S = 15 * 60
PIN_S = 5 * 60  # how long "admin" waits for the PIN
YES_S = 5 * 60  # how long a question or a summary waits for its answer
MODE = "club:admin:mode:"
KEEP_S = 12 * 60 * 60  # an ended session is remembered this long, to say so instead of passing a staff text to Val
PAGE_LINES, PAGE_CHARS = 8, 700

Reply = str | list[str]


@dataclass
class Command:
    name: str
    action: str
    topic: str
    help: str
    run: Callable[..., Awaitable[Reply]]
    fields: dict[str, str] = field(default_factory=dict)
    say: list[re.Pattern] = field(default_factory=list)


COMMANDS: dict[str, Command] = {}
TOPICS = ("dashboard", "orders", "carts", "clients", "drivers", "calls", "payments", "products", "hours", "team")


def command(name: str, *, action: str, topic: str, help: str = "", fields: dict[str, str] | None = None, say: list[str]):
    assert action in admins.ACTIONS, f"unknown action {action}"
    assert name not in COMMANDS, f"{name} is taken"
    assert topic in TOPICS, topic

    def add(run):
        COMMANDS[name] = Command(name, action, topic, help, run, fields or {}, [re.compile(p, re.I | re.S) for p in say])
        return run

    return add


class Pick(Exception):
    """More than one record fits (options), or a part is missing (no options)."""

    def __init__(self, field: str, question: str, options: list[tuple[str, str]] | None = None):
        super().__init__(question)
        self.field, self.question, self.options = field, question, options or []


class NeedsYes(Exception):
    def __init__(self, summary: str):
        super().__init__(summary)
        self.summary = summary


@dataclass
class Ctx:
    """One run of one command: who asked, what they've confirmed, and its entry in the log."""
    admin: dict[str, Any]
    entry: str
    parts: dict[str, Any]
    confirmed: str | None = None

    def pick(self, field: str, question: str, options: list[tuple[str, str]]) -> str:
        """The id of the one record that fits, asking when there's more than one. Never a guess."""
        if len(options) != 1:
            raise Pick(field, question, options)
        self.parts[field] = {"id": options[0][0], "label": options[0][1]}
        return options[0][0]

    def chosen(self, field: str) -> str | None:
        """The id already settled for this part, by an earlier answer."""
        v = self.parts.get(field)
        return v["id"] if isinstance(v, dict) else None

    def confirm(self, summary: str) -> None:
        """Go on only after a YES to exactly this summary. If anything in it has changed since, it's asked again."""
        if self.confirmed != summary:
            raise NeedsYes(summary)
        self.confirmed = None

    def before(self, target: str, state: Any) -> None:
        """Call right before a change; if the log can't be written, the change isn't made."""
        admin_log.before(self.entry, target, state)

    def after(self, state: Any) -> None:
        try:
            admin_log.after(self.entry, state)
        except Exception:  # the change is made; saying it failed would be wrong
            log.exception("couldn't log how %s ended", self.entry)


# ------------------------------------------------------------ the session

def _load(a: dict[str, Any]) -> dict[str, Any] | None:
    s = kv.fetch(MODE + a["phone"])
    return s if s and s["id"] == a["id"] and s["stage"] != "off" else None


def _save(a: dict[str, Any], s: dict[str, Any]) -> None:
    kv.save(MODE + a["phone"], {**s, "id": a["id"]}, KEEP_S)


def end(a: dict[str, Any]) -> None:
    """End their admin mode. Saved, not deleted: a store error has to be heard."""
    _save(a, {"stage": "off"})


def _start_on(a: dict[str, Any]) -> dict[str, Any]:
    s = {"stage": "on", "until": time.time() + IDLE_S}
    _save(a, s)
    return s


def _note(a: dict[str, Any], what: str, outcome: str, note: str = "") -> None:
    admin_log.done(admin_log.start(a, what), outcome, note)


# ------------------------------------------------------------ getting in

LOOKS_LIKE_PIN = re.compile(r"(?=(?:\D*\d){4})[\w\s.\-#*]{4,14}")


def _ask_pin(a: dict[str, Any]) -> list[str]:
    if m := admin_pins.locked_for(a):
        return [f"Too many wrong PINs. Try again in {m} minutes."]
    if not admin_pins.is_set(a):
        from app.channels import sms_bridge

        return [f"Set your text PIN on the dashboard first: {sms_bridge._link_base()}/admin/pin"]
    _save(a, {"stage": "pin", "until": time.time() + PIN_S})
    return ["PIN?"]


def _try_pin(a: dict[str, Any], text: str) -> list[str]:
    if m := admin_pins.locked_for(a):
        end(a)
        return [f"Too many wrong PINs. Try again in {m} minutes."]
    left = admin_pins.check(a, re.sub(r"\D", "", text) if re.fullmatch(r"[\d\s.\-]+", text) else "")
    if left is None:
        _note(a, "sign in", "done")
        _start_on(a)
        return [f"Admin mode is on, {a['name']}. Text help for what you can do, or exit to shop. It ends after 15 minutes without a text."]
    _note(a, "sign in", "refused", f"wrong PIN, {left} tries left")
    if not left:
        log.warning("admin texts locked for %s: too many wrong PINs", a["name"])
        end(a)
        return [f"Wrong PIN. Admin texts are locked for {admin_pins.LOCK_S // 60} minutes."]
    return [f"Wrong PIN. {left} {'try' if left == 1 else 'tries'} left."]


# ------------------------------------------------------------ one text

def is_staff(handle: str) -> bool:
    """For logs: a listed number's texts can hold a PIN, so they're never written out."""
    try:
        return admins.get(handle, strict=True) is not None
    except kv.Unavailable:
        return True


def _plain(text: str) -> str:
    text = text.replace("\u2019", "'").replace("\u2018", "'").replace("\u201c", '"').replace("\u201d", '"')
    text = re.sub(r"[^\S\n]+", " ", text).strip().rstrip(".!? ").strip()
    return re.sub(r"^(?:(?:hey|hi|ok|okay|please|pls|can you|could you|will you|val),? )+|,? (?:please|pls|thanks|thank you)$", "", text, flags=re.I).strip()


def read(a: dict[str, Any], text: str) -> tuple[Command, dict[str, Any]] | None:
    """The command a text spells out, with its parts. An exact phrasing only; admin_ai reads the rest."""
    said = _plain(text)
    for c in COMMANDS.values():
        for p in c.say:
            if m := p.fullmatch(said):
                return c, {k: v.strip() for k, v in m.groupdict().items() if v and v.strip()}
    return None


def _page(s: dict[str, Any], lines: list[str]) -> str:
    """As much as fits in one short text; the rest waits for "more"."""
    lines = [x for x in "\n".join(lines).split("\n") if x.strip()]
    n, size = 0, 0
    while n < len(lines) and n < PAGE_LINES and (n == 0 or size + len(lines[n]) < PAGE_CHARS):
        size += len(lines[n]) + 1
        n += 1
    s["more"] = lines[n:]
    return "\n".join([line[:PAGE_CHARS] for line in lines[:n]] + ([f"{len(s['more'])} more lines. Text more."] if s["more"] else []))


def _help(a: dict[str, Any], topic: str = "") -> list[str]:
    mine = [c for c in COMMANDS.values() if c.help and admins.can(a, c.action)]
    topics = [t for t in TOPICS if any(c.topic == t for c in mine)]
    if topic in topics:
        return [c.help for c in mine if c.topic == topic]
    return ["Ask in your own words, like: show open carts. For examples, text help and a topic:", ", ".join(topics), "exit: back to shopping with Val"]


async def route(handle: str, text: str) -> list[str] | None:
    """The answer to an admin's text, or None when the text is a customer's and Val should take it."""
    a = admins.get(handle, strict=True)  # a store error is raised: a staff text must never go to Val as a shopper's
    if not a:
        return None
    said = _plain(text)
    word = said.lower().strip("/.,!?:")
    s = _load(a)
    now = time.time()

    if not s or s["until"] < now or s["stage"] == "pin":
        if m := re.fullmatch(r"admin(?:[ :,]+([\d\s.\-]{4,14}))?", word):
            asked = _ask_pin(a)
            return _try_pin(a, m[1]) if m[1] and asked == ["PIN?"] else asked
        if s and s["stage"] == "pin" and s["until"] >= now:
            if word in ("exit", "cancel"):
                end(a)
                return ["OK. You're shopping with Val."]
            if LOOKS_LIKE_PIN.fullmatch(text.strip()):
                return _try_pin(a, text.strip())
            end(a)  # they've moved on to shopping
            return None
        if s and s["stage"] == "on":  # said once, so a staff text doesn't quietly become a shopper's
            end(a)
            return ["Admin mode ended after 15 minutes without a text, so nothing was done with that. Text admin to go back in, or send it again to shop with Val."]
        if re.fullmatch(r"\d{6,8}", text.strip()) and (s or admin_pins.locked_for(a)):  # a late PIN must not reach Val's chat
            return ["That wasn't read. Text admin first, then your PIN."]
        return None

    # Whatever was waiting for an answer is used up by this text, whatever it says.
    yes, ask, more = s.pop("yes", None), s.pop("ask", None), s.pop("more", [])
    s["until"] = now + IDLE_S
    _save(a, s)
    if word in ("exit", "quit", "log out", "logout", "sign out", "customer"):
        _note(a, "sign out", "done")
        end(a)
        return ["Admin mode is off. You're shopping with Val again."]
    if word == "admin":
        return ["Admin mode is already on. Text help for what you can do, or exit to shop."]
    if m := re.fullmatch(r"(?:help|menu|commands|what can (?:i|you) do)(?: (?:with |on |for )?(\w+))?", word):
        out = _page(s, _help(a, m[1] or ""))
        _save(a, s)
        return [out]
    if word == "more" and ask and ask["until"] >= now and ask["options"]:
        lines = _choices(ask, ask["rest"]) if ask.get("rest") else ["That's all of them. Reply with a number, or cancel."]
        s["ask"] = {**ask, "until": now + YES_S}
        _save(a, s)
        return ["\n".join(lines)]
    if word == "more":
        out = _page(s, more) if more else "That's everything."
        _save(a, s)
        return [out]
    if text.strip().rstrip(".!").lower() == "yes":  # the word alone, as they sent it
        if not yes or yes["until"] < now:
            return ["Nothing is waiting for a YES." if not yes else "That took too long, so nothing was changed. Ask again."]
        return await _run(a, s, COMMANDS[yes["command"]], yes["parts"], text, confirmed=yes["summary"])
    if word in ("no", "cancel", "stop", "never mind", "nevermind", "nope"):
        return ["OK, nothing was changed." if yes or ask else "There's nothing to cancel. To cancel an order, add its number."]
    if yes and re.match(r"(?:yes|yep|yeah|y|ok|okay|sure|confirm)\b", text.strip().lower()) and not read(a, text):
        return ["Nothing was changed. It takes just the word YES. Ask again to see the summary."]

    found = read(a, text)
    if ask and ask["until"] < now:
        ask = None
    if ask and not found:
        if parts := _answer(ask, said):
            return await _run(a, s, COMMANDS[ask["command"]], parts, text)
        if ask["options"]:
            s["ask"] = ask
            _save(a, s)
            return [f"Reply with a number from 1 to {len(ask['options'])}, or cancel."]
    if not found and re.search(r"pass\s?(?:word|code)|\bpin\b", said, re.I):  # it may hold one: not logged, and not sent anywhere
        _note(a, "a text about a password", "refused")
        return ["Never text a password or PIN. To get a driver a new password, text: reset password for, then their name."]
    if not found:
        from app.channels import admin_ai

        found = await admin_ai.read(a, said)
    if not found and ask:  # still waiting for a product's name
        s["ask"] = ask
        _save(a, s)
        return [f"No product matches “{said[:60]}”, and nothing was changed. Send the product's name, or cancel."]
    if not found:
        _note(a, "not understood", "refused")
        return ["I didn't get that, and nothing was changed. Text help for examples, or exit to shop with Val."]
    return await _run(a, s, found[0], found[1], text)


def _choices(ask: dict[str, Any], options: list[list[str]]) -> list[str]:
    """The next nine to choose from, numbered; "more" shows the rest."""
    ask["options"], ask["rest"] = options[:9], options[9:]
    return [f"{i}. {o[1]}" for i, o in enumerate(ask["options"], 1)] + ([f"{len(ask['rest'])} more fit. Text more, or send a fuller name."] if ask["rest"] else [])


def _answer(ask: dict[str, Any], said: str) -> dict[str, Any] | None:
    """Their answer to "which one?" or to a question about a missing part, put into the command's parts."""
    from app.channels import admin_find

    opts = ask["options"]
    if ask["field"] == "product" and not re.fullmatch(r"(?:number |#)?\d{1,2}", said, re.I):
        name = admin_find.said_product(said).lower()  # one on the list, or else a new search
        hits = [o for o in opts if name == o[1].split(" (")[0].lower()] or [o for o in opts if len(name) > 2 and name in o[1].lower()]
        if len(hits) != 1:
            return {**ask["parts"], "product": said} if admin_find.known_product(said) else None
        return {**ask["parts"], "product": {"id": hits[0][0], "label": hits[0][1]}}
    elif not opts and ask["field"] == "product":
        return None
    if not opts:
        return {**ask["parts"], ask["field"]: said}
    if (m := re.fullmatch(r"(?:number |#)?(\d{1,2})", said, re.I)) and 1 <= int(m[1]) <= len(opts):
        hit = opts[int(m[1]) - 1]
    else:
        hits = [o for o in opts if len(said) > 2 and said.lower() in o[1].lower()]
        if len(hits) != 1:
            return None
        hit = hits[0]
    return {**ask["parts"], ask["field"]: {"id": hit[0], "label": hit[1]}}


async def _run(a: dict[str, Any], s: dict[str, Any], c: Command, parts: dict[str, Any], text: str, confirmed: str | None = None) -> list[str]:
    entry = admin_log.start(a, c.name, "" if re.search(r"pass\s?(?:word|code)|\bpin\b", text, re.I) else text)
    ctx = Ctx(a, entry, dict(parts), confirmed)
    note = ""
    try:
        admins.check(a, c.action)  # in code, every time: also on the YES
        out = await c.run(ctx, **{k: ctx.parts.get(k) for k in c.fields})
        outcome, reply = "done", _page(s, [out] if isinstance(out, str) else out)
    except Pick as p:
        s["ask"] = {"command": c.name, "parts": ctx.parts, "field": p.field, "until": time.time() + YES_S}
        reply = "\n".join([p.question, *_choices(s["ask"], [list(o) for o in p.options])])
        outcome = "asked"
    except NeedsYes as y:
        s["yes"] = {"command": c.name, "parts": ctx.parts, "summary": y.summary, "until": time.time() + YES_S}
        changed = "This has changed since you were asked. " if confirmed else ""
        reply, outcome = f"{changed}{y.summary}\nReply YES to go ahead.", "asked"
    except (admins.Refused, team.TeamError) as e:
        reply, outcome = e.message, "refused"
        note = e.message
    except kv.Unavailable:
        log.exception("admin command %s: store down", c.name)
        reply, outcome = "Val couldn't reach its records, so that may not be done. Check before trying again.", "failed"
    except Exception:
        log.exception("admin command %s failed", c.name)
        reply, outcome = "Something went wrong part way. Check how it stands before trying again.", "failed"
    try:
        admin_log.done(entry, outcome, note)
        _save(a, s)
    except kv.Unavailable:
        log.exception("couldn't finish the log for %s", c.name)
        if outcome == "asked":
            return ["Val couldn't reach its records, so nothing was changed. Try again in a minute."]
    return [reply]


from app.channels import admin_commands, support_text  # noqa: E402,F401  (they add the commands)
