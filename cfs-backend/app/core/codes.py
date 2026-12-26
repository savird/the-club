"""One-time codes texted to a mobile number, for the dashboard's sign-in and for customers'.

Each request for a code has its own id, which the page sends back with the code. So someone else asking
for a code to your number can't cancel the one you're typing in, and their wrong guesses don't use up yours.
"""
import asyncio
import hashlib
import hmac
import logging
import re
import secrets
import time

from app.store import kv

log = logging.getLogger("val.codes")

TTL_S = 10 * 60
TRIES = 5
RESEND_S = 30
PER_HOUR = 5  # to one number, asked for from one place
PER_NUMBER_HOUR = 12  # to one number, from everywhere
PER_VISITOR_HOUR = 12  # from one place, to any number: it can't be used to text strangers


class Limited(Exception):
    """No code was sent, and why, in words for the person asking."""


def digest(*parts: str) -> str:
    return hashlib.sha256(":".join(parts).encode()).hexdigest()


def _within(what: str, limit: int) -> bool:
    return kv.incr(f"club:codes:{what}:{int(time.time() // 3600)}", 60 * 60 * 2) <= limit


async def send(kind: str, d: str, visitor: str, words: str) -> str:
    """Text a code to a 10-digit number and return the request's id. `words` follows the code in the text."""
    who = visitor or "unknown"
    if not kv.claim(f"club:codes:wait:{kind}:{d}:{who}", RESEND_S):
        raise Limited("We just sent a code. Give it a moment, then try again.")
    if not (_within(f"{kind}:{d}:{who}", PER_HOUR) and (not visitor or _within(f"from:{who}", PER_VISITOR_HOUR)) and _within(f"{kind}:{d}", PER_NUMBER_HOUR)):
        log.warning("too many %s codes asked for this hour", kind)
        raise Limited("That's a lot of codes in a row. Try again in an hour.")
    code, request = f"{secrets.randbelow(10**6):06d}", secrets.token_urlsafe(18)
    from app.channels import sms_bridge  # it imports the store, which this module is beside

    kv.save(f"club:codes:{kind}:{request}", {"phone": d, "hash": digest(request, code)}, TTL_S)
    try:
        await asyncio.to_thread(sms_bridge._send, f"+1{d}", f"{code} {words}")
    except Exception as e:
        log.error("couldn't text a code: %s", e)
        raise Limited("We couldn't text that number. Check it and try again.") from None
    return request


def check(kind: str, d: str, request: str, code: str) -> bool:
    """Is this the code that was sent for this request? It works once and allows a few tries."""
    if not re.fullmatch(r"[\w-]{10,60}", request or ""):
        return False
    sent = kv.fetch(f"club:codes:{kind}:{request}")
    if not sent or sent["phone"] != d or kv.incr(f"club:codes:tries:{request}", TTL_S) > TRIES:
        return False
    if not hmac.compare_digest(sent["hash"], digest(request, code.strip())):
        return False
    return kv.claim(f"club:codes:used:{request}", TTL_S)
