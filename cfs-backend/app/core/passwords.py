"""Usernames and passwords, for customers and for drivers.

Only a salted scrypt hash of a password is ever stored. Nothing here, or anywhere else, can give a password
back: staff can only set a new one. Sign-in tries are counted, so passwords can't be guessed one after another.
"""
import base64
import hashlib
import hmac
import re
import secrets

from app.store import kv

LOG2_N, R, P = 15, 8, 3  # about 32 MB and under half a second a try (OWASP's scrypt settings)
SHORTEST, LONGEST = 8, 128

WINDOW_S = 15 * 60
PER_NAME_HERE = 8  # tries at one username from one place
PER_PLACE = 40  # tries from one place, at any username
PER_NAME = 60  # tries at one username from everywhere, so many places together can't guess it either


class Problem(ValueError):
    """Something typed on a form that can't be used, and which field to say it beside. 409 when it's taken."""

    def __init__(self, field: str, message: str, status: int = 400):
        super().__init__(message)
        self.field, self.message, self.status = field, message, status


class TooMany(Exception):
    """Too many sign-in tries. Says so in words for the person signing in."""

    def __init__(self):
        super().__init__("Too many tries. Wait 15 minutes, then try again.")


# ---------- what may be used ----------

# What people pick most. Compared after taking off case and the digits and marks around it, so
# "Password123!" is caught too.
COMMON = frozenset("""password passw0rd p@ssw0rd p@ssword pass qwerty qwertyuiop qwert asdfgh asdfghjkl zxcvbn zxcvbnm abc abcd abcdef
letmein welcome admin administrator login iloveyou monkey dragon sunshine princess football baseball basketball superman batman
trustno master shadow michael jennifer jordan charlie freedom whatever starwars pokemon computer secret changeme default guest test
testing hello hunter summer winter spring autumn january december arizona phoenix cannabis weed marijuana driver val valclub
copperstate theclub q1w2e3r4 1q2w3e4r 1q2w3e4r5t a1b2c3d4 qazwsx 1qaz2wsx""".split())


def username(raw: str) -> str:
    """The username as it will be shown. Upper and lower case are the same person (key())."""
    u = (raw or "").strip()
    if not u:
        raise Problem("username", "Enter a username.")
    if not re.fullmatch(r"[A-Za-z][A-Za-z0-9._-]{2,29}", u):
        raise Problem("username", "Use 3 to 30 letters, numbers, dots, dashes or underscores, starting with a letter.")
    return u


def key(raw: str) -> str:
    return (raw or "").strip().lower()


def check(password: str, name: str = "") -> str:
    """The password if it's strong enough, else a Problem that says what to change."""
    def no(why: str) -> Problem:
        return Problem("password", why)

    if len(password) < SHORTEST:
        raise no(f"Use at least {SHORTEST} characters.")
    if len(password) > LONGEST:
        raise no(f"Use {LONGEST} characters or fewer.")
    if not re.search(r"[^\W\d_]", password) or not re.search(r"\d", password):
        raise no("Use at least one letter and one number.")
    low = password.lower()
    if low in COMMON or re.sub(r"^[\W\d_]+|[\W\d_]+$", "", low) in COMMON or len(set(low)) < 5:
        raise no("That password is too easy to guess. Try a few unrelated words and a number.")
    if len(key(name)) >= 3 and key(name) in low:
        raise no("Don't use your username in your password.")
    return password


def check_pair(password: str, confirm: str, name: str = "") -> str:
    check(password, name)
    if password != confirm:
        raise Problem("confirm", "The passwords don't match.")
    return password


# ---------- hashing ----------


def _scrypt(password: str, salt: bytes, n: int, r: int, p: int) -> bytes:
    return hashlib.scrypt(password.encode(), salt=salt, n=2**n, r=r, p=p, maxmem=256 * 2**n * r + 2**20, dklen=32)


def hashed(password: str) -> str:
    salt = secrets.token_bytes(16)
    return "$".join(("scrypt", str(LOG2_N), str(R), str(P), base64.b64encode(salt).decode(),
                     base64.b64encode(_scrypt(password, salt, LOG2_N, R, P)).decode()))


_nobody: list[str] = []


def matches(password: str, stored: str | None) -> bool:
    """Is this the password? With no such account it does the same work, so the time taken doesn't say which it was."""
    if not stored:
        if not _nobody:
            _nobody.append(hashed(secrets.token_urlsafe(16)))
    _, n, r, p, salt, want = (stored or _nobody[0]).split("$")
    got = _scrypt(password[:LONGEST + 1], base64.b64decode(salt), int(n), int(r), int(p))
    return hmac.compare_digest(got, base64.b64decode(want)) and bool(stored)


# ---------- limits ----------


def _here(kind: str, name: str, visitor: str) -> str:
    return f"club:tries:{kind}:{hashlib.sha256(key(name).encode()).hexdigest()[:24]}:{visitor or 'unknown'}"


def count_try(kind: str, name: str, visitor: str) -> None:
    """Count a sign-in try before looking at the password. Raises TooMany once there have been too many."""
    here = _here(kind, name, visitor)
    tries = [(here, PER_NAME_HERE), (here.rsplit(":", 1)[0] + ":all", PER_NAME)]
    if visitor:
        tries.append((f"club:tries:{kind}:from:{visitor}", PER_PLACE))
    if any([kv.incr(k, WINDOW_S) > limit for k, limit in tries]):  # a list, so every one is counted
        raise TooMany()


def right(kind: str, name: str, visitor: str) -> None:
    """They got it: their earlier slips no longer count."""
    kv.delete(_here(kind, name, visitor))


def limit(what: str, visitor: str, most: int, window_s: int = 3600) -> None:
    """At most this many from one place in the window."""
    if visitor and kv.incr(f"club:tries:{what}:from:{visitor}", window_s) > most:
        raise TooMany()
