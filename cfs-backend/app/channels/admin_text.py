"""Admin controls by text, on the same number customers use.

An approved number (app/store/admins.py) starts as a customer. Texting "admin" switches it to admin
mode, "exit" switches back, and so do 30 minutes without a text. Anyone else who texts "admin" is
just a customer talking to Val: route() returns None and Val answers as usual.

To add a command, add it to this file, or to a module this file imports at the bottom:

    @command("packed", action="orders.pack", help="packed 20612: mark an order packed")
    async def packed(admin, args, text): return "Order VL-20612 is packed."

admin is their entry in the list ({"phone", "name", "role"}), args is what follows the command word and
text is the whole message. match= adds other phrasings: a pattern the whole message has to fit.
anywhere=True lets a listed number use the command without texting "admin" first; leave it off unless
the text can't be mistaken for shopping. Return one text or a list of them. The role is checked before
the command runs. Raise team.TeamError(status, message) to answer with a problem.
"""
import logging
import re
import time
from dataclasses import dataclass
from typing import Any, Awaitable, Callable

from app.agent import shop
from app.channels import team
from app.store import admins, kv, orders

log = logging.getLogger("val.admin")

IDLE_S = 30 * 60
MODE = "club:admin:mode:"
EXIT = ("exit", "customer")

Run = Callable[[dict[str, Any], str, str], Awaitable[str | list[str]]]


@dataclass
class Command:
    name: str
    action: str
    help: str
    run: Run
    match: re.Pattern | None = None
    anywhere: bool = False


COMMANDS: dict[str, Command] = {}


def command(name: str, *, action: str, help: str, match: str | None = None, anywhere: bool = False):
    assert action in admins.ACTIONS, f"unknown action {action}"
    assert name not in COMMANDS and name not in (*EXIT, "admin", "help"), f"{name} is taken"

    def add(run: Run) -> Run:
        COMMANDS[name] = Command(name, action, help, run, re.compile(match, re.I) if match else None, anywhere)
        return run

    return add


def _find(word: str, text: str) -> Command | None:
    bare = text.strip().rstrip(".!? ").replace("\u2019", "'")  # phones type a curly apostrophe
    return COMMANDS.get(word) or next((c for c in COMMANDS.values() if c.match and c.match.fullmatch(bare)), None)


def _mode_on(a: dict[str, Any]) -> bool:
    m = kv.get(MODE + a["phone"])
    return bool(m) and m["id"] == a["id"] and m["until"] > time.time()


def _stay_on(a: dict[str, Any]) -> None:
    kv.put(MODE + a["phone"], {"id": a["id"], "until": time.time() + IDLE_S}, IDLE_S)


def _help(a: dict[str, Any]) -> str:
    return "\n".join([*(c.help for c in COMMANDS.values() if admins.can(a, c.action)), "exit: back to shopping with Val"])


async def route(handle: str, text: str) -> list[str] | None:
    """Val's answer to an admin's text, or None when the text is a customer's and Val should take it."""
    a = admins.get(handle)
    if not a:
        return None
    word, _, args = text.strip().partition(" ")
    word = word.lower().strip("/.,!?:")
    if word == "admin" and not args.strip():
        _stay_on(a)
        return [f"Admin mode is on, {a['name']}. Text help for commands, or exit to shop. It turns off after 30 minutes without a text."]
    c = _find(word, text)
    if not _mode_on(a):
        return await _run(a, c, args, text) if c and c.anywhere else None
    if word in EXIT and not args.strip():
        kv.delete(MODE + a["phone"])
        return ["Admin mode is off. You're shopping with Val again."]
    _stay_on(a)
    if word == "help":
        return [_help(a)]
    if not c:
        return ["That isn't an admin command. Text help for the list, or exit to shop with Val."]
    return await _run(a, c, args, text)


async def _run(a: dict[str, Any], c: Command, args: str, text: str) -> list[str]:
    try:
        admins.check(a, c.action)
        out = await c.run(a, args.strip(), text.strip())
    except (admins.Refused, team.TeamError) as e:
        return [e.message]
    except Exception:
        log.exception("admin command %s failed", c.name)
        return ["Something went wrong with that. Check the dashboard before trying again."]
    return [out] if isinstance(out, str) else out


# ---------- orders and deliveries ----------

STATUS = {"confirmed": "to pack", "packed": "packed", "out": "out for delivery", "delivered": "delivered", "canceled": "canceled"}


def find_order(ref: str) -> dict[str, Any]:
    """The order a text names: VL-20612, vl20612 or just 20612."""
    d = re.sub(r"\D", "", ref)
    o = next((o for o in orders.all_orders() if d and re.sub(r"\D", "", o["id"]) == d), None)
    if not o:
        raise team.TeamError(404, f"I can't find order {ref}." if ref else "Which order? Add its number, like 20612.")
    return o


def _name(o: dict) -> str:
    m = shop.MEMBERS.get(o.get("member") or "") or {}
    return " ".join(p for p in (m.get("first"), m.get("last")) if p) or "Guest"


def _line(o: dict) -> str:
    paid = "" if orders.payable(o) else ", not paid"
    driver = f", {o['driver']['name']}" if o.get("driver") else ""
    return f"{o['id']} {_name(o)}: {STATUS[o['status']]}{paid}{driver}. {o['day']} {o['slot']}".strip()


@command("orders", action="orders.view", help="orders: every active order")
async def _orders(a, args, text):
    active = [o for o in orders.all_orders() if o["status"] in ("confirmed", "packed", "out")]
    if not active:
        return "No active orders."
    more = [f"And {len(active) - 15} more on the dashboard."] if len(active) > 15 else []
    return "\n".join([*(_line(o) for o in active[:15]), *more])


@command("order", action="orders.view", help="order 20612: one order's details")
async def _order(a, args, text):
    o = find_order(args)
    items = [f"{l['qty']} x {shop.BY_ID[l['id']]['name']}" for l in o["lines"] if l["id"] in shop.BY_ID]
    return "\n".join([_line(o), *items, f"Total ${o['total']:.2f}", o.get("address_line") or ""]).strip()


async def _move(a: dict, args: str, status: str) -> str:
    o = find_order(args)
    if o["status"] == status:
        return f"Order {o['id']} is already {STATUS[status]}."
    if o["status"] in ("delivered", "canceled"):
        return f"Order {o['id']} is already {STATUS[o['status']]}. Reopen it on the dashboard first."
    o = await team.change_order(a, o["id"], status=status)
    t = (o.get("texts") or [{}])[-1]
    told = "The customer was texted." if t.get("status") == status and t.get("sent") else "The customer was not texted."
    return f"Order {o['id']} is {STATUS[status]}. {told}"


@command("packed", action="orders.pack", help="packed 20612: mark it packed")
async def _packed(a, args, text):
    return await _move(a, args, "packed")


@command("out", action="orders.send_out", help="out 20612: mark it out for delivery")
async def _out(a, args, text):
    return await _move(a, args, "out")


@command("delivered", action="orders.deliver", help="delivered 20612: mark it delivered")
async def _delivered(a, args, text):
    return await _move(a, args, "delivered")


@command("cancel", action="orders.cancel", help="cancel 20612: cancel it (asks you to confirm)")
async def _cancel(a, args, text):
    ref, _, yes = args.partition(" ")
    o = find_order(ref)
    if yes.strip().lower() != "yes" and o["status"] not in ("delivered", "canceled"):
        return f"Cancel {o['id']} for {_name(o)}, ${o['total']:.2f}? To confirm, text: cancel {o['id']} yes"
    return await _move(a, ref, "canceled")


@command("drivers", action="orders.view", help="drivers: who can deliver")
async def _drivers(a, args, text):
    return "\n".join(f"{d['name']}, {d.get('vehicle') or 'no vehicle listed'}" for d in team.drivers()) or "No drivers."


@command("assign", action="orders.assign_driver", help="assign 20612 Marcus: give it to a driver (or none)")
async def _assign(a, args, text):
    ref, _, name = args.partition(" ")
    o, name = find_order(ref), name.strip().lower()
    if o["status"] in ("delivered", "canceled"):
        return f"Order {o['id']} is already {STATUS[o['status']]}."
    if name == "none":
        await team.change_order(a, o["id"], set_driver=True)
        return f"Order {o['id']} has no driver now."
    hits = [d for d in team.drivers() if name and d["name"].lower().startswith(name)]
    if len(hits) != 1:
        return "Which driver? Text drivers for the list, then use the full name." if name else f"Who should take it? For example: assign {o['id']} Marcus"
    await team.change_order(a, o["id"], driver_id=hits[0]["id"], set_driver=True)
    return f"{hits[0]['name']} has order {o['id']}."


from app.channels import support_text  # noqa: E402,F401  (support calls and callers' carts)
