"""Set up, fill, check, back up and restore the database. Step by step: docs/SUPABASE.md. From cfs-backend/:

    .venv/bin/python scripts/store.py --env FILE --project REF migrate
    .venv/bin/python scripts/store.py --env FILE --project REF copy [--write]
    .venv/bin/python scripts/store.py --env FILE --project REF compare
    .venv/bin/python scripts/store.py --env FILE --project REF backup FOLDER
    .venv/bin/python scripts/store.py --env FILE --project REF restore BACKUP [--write] [--replace]

Settings come only from FILE, never from .env.local: POSTGRES_URL, and for copy and compare the old Upstash store's
KV_REST_API_URL with KV_REST_API_READ_ONLY_TOKEN (or KV_REST_API_TOKEN). --project must be the Supabase project that
POSTGRES_URL belongs to, so the wrong database can't be written to by accident. The old store is only ever read.
"""
import argparse
import datetime as dt
import hashlib
import json
import os
import sys
import time
import urllib.request
from collections import Counter
from pathlib import Path
from urllib.parse import urlsplit

import psycopg
from dotenv import dotenv_values

ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS = ROOT / "supabase/migrations"

# Every kind of thing the backend keeps (tests/test_store_script.py checks this against the code).
LISTS_NEWEST_FIRST = ("club:accounts", "club:orders:index", "club:orders:of:", "club:admin:log")
QUEUES = ("club:sms:inbox:",)
RECORDS = (
    "club:account:", "club:account-login:", "club:account-phone:", "club:admin:driver-reset:", "club:admin:log:", "club:admin:mode:",
    "club:admin:pin:", "club:admin:pin-fails:", "club:admin:pin-lock:", "club:admin:session:", "club:admins", "club:calls", "club:calls:limit:",
    "club:calls:to:", "club:calls:told:", "club:cart:", "club:cart-code:", "club:cart-code-misses:", "club:cart-code-of:", "club:cart-code-opened:",
    "club:chat:", "club:chat:here:", "club:codes:", "club:driver-at:", "club:driver-push:", "club:driver-push-key", "club:driver:session:", "club:drivers", "club:ezepay:autopay",
    "club:ezepay:payments", "club:ezepay:postbacks", "club:ezepay:sessions", "club:guest:", "club:guest-join:", "club:member:id-link:", "club:member:reset:",
    "club:discounts", "club:member:session:", "club:member:texted:", "club:member:ticket:", "club:onfleet:drivers", "club:order:", "club:pilot-joined", "club:pilot-rules", "club:order-sent:", "club:orders", "club:pilot",
    "club:shift", "club:sms:lock:", "club:sms:look", "club:sms:replies:", "club:sms:seen:", "club:sms:thread:", "club:stock:", "club:stock:gap", "club:tries:",
)


class Stop(Exception):
    pass


def family(kind: str, key: str) -> str:
    """Which kind of thing this is, without the id or phone number in it, so it can be shown."""
    if key.endswith(":lock"):
        return "locks"
    best = max((f for f in (RECORDS if kind == "kv" else LISTS_NEWEST_FIRST + QUEUES) if key == f or (f.endswith(":") and key.startswith(f))), key=len, default="")
    return best or f"NOT KNOWN: {':'.join(key.split(':')[:2])}"


def digest(value: str | list[str]) -> str:
    return hashlib.sha256(json.dumps(value).encode()).hexdigest()


# --- the old store, read only ---

class Old:
    READS = {"DBSIZE", "SCAN", "TYPE", "GET", "PTTL", "LRANGE"}

    def __init__(self, env: dict):
        self.url = (env.get("KV_REST_API_URL") or env.get("UPSTASH_REDIS_REST_URL") or "").rstrip("/")
        self.token = env.get("KV_REST_API_READ_ONLY_TOKEN") or env.get("KV_REST_API_TOKEN") or env.get("UPSTASH_REDIS_REST_TOKEN") or ""
        if not (self.url and self.token):
            raise Stop("The old store's KV_REST_API_URL and KV_REST_API_READ_ONLY_TOKEN aren't in the settings file.")

    def ask(self, commands: list[list]) -> list:
        if any(c[0] not in self.READS for c in commands):
            raise AssertionError("only reads are allowed here")
        out = []
        for i in range(0, len(commands), 200):
            req = urllib.request.Request(self.url + "/pipeline", data=json.dumps([[str(x) for x in c] for c in commands[i:i + 200]]).encode(),
                                         headers={"Authorization": f"Bearer {self.token}", "Content-Type": "application/json"}, method="POST")
            try:
                with urllib.request.urlopen(req, timeout=30) as r:
                    answers = json.loads(r.read())
            except (OSError, ValueError) as e:
                raise Stop(f"The old store didn't answer: {e}") from None
            for a in answers:
                if a.get("error"):
                    raise Stop(f"The old store refused a read: {a['error']}")
                out.append(a["result"])
        return out

    def keys(self) -> list[str]:
        found, cursor = set(), "0"
        while True:
            cursor, some = self.ask([["SCAN", cursor, "COUNT", 500]])[0]
            found.update(some)
            if str(cursor) == "0":
                return sorted(found)

    def read(self, keys: list[str] | None = None) -> dict[tuple[str, str], tuple]:
        """{(kind, key): (value, milliseconds left or None)}; a list's value is its items, oldest first."""
        keys = self.keys() if keys is None else keys
        kinds = self.ask([["TYPE", k] for k in keys])
        if odd := {t for t in kinds if t not in ("string", "list", "none")}:
            raise Stop(f"The old store holds something this can't copy: {odd}")
        there = [(k, t) for k, t in zip(keys, kinds) if t != "none" and family("kv", k) != "locks"]
        values = self.ask([["GET", k] if t == "string" else ["LRANGE", k, 0, -1] for k, t in there])
        left = self.ask([["PTTL", k] for k, _ in there])
        out = {}
        for (k, t), v, ms in zip(there, values, left):
            if v is None or v == [] or ms == -2 or ms == 0:
                continue  # expired while this was reading
            if t == "list" and k not in LISTS_NEWEST_FIRST and not k.startswith("club:orders:of:") and not k.startswith(QUEUES):
                raise Stop(f"The old store has a list this doesn't know the order of: {family('list', k)}")
            if t == "list" and not k.startswith(QUEUES):
                v = v[::-1]
            out["kv" if t == "string" else "list", k] = (v, ms if ms > 0 else None)
        return out


# --- the database ---

def project(url: str) -> str:
    """The Supabase project an address belongs to: postgres.REF@...pooler..., or db.REF.supabase.co."""
    u = urlsplit(url)
    if u.hostname in ("localhost", "127.0.0.1"):
        return "local"
    user, host = u.username or "", (u.hostname or "").split(".")
    return user.split(".", 1)[1] if "." in user else host[1] if host[0] == "db" and len(host) > 2 else ""


def connect(env: dict, want: str) -> psycopg.Connection:
    from app.store.kv import _dsn
    url = env.get("POSTGRES_URL") or ""
    if not url:
        raise Stop("POSTGRES_URL isn't in the settings file.")
    if project(url) != want:
        raise Stop(f"POSTGRES_URL isn't for the project named with --project ({want}). Nothing was done.")
    return psycopg.connect(_dsn(url), prepare_threshold=None, connect_timeout=15)


ALIVE = "(expires_at is null or expires_at > now())"


def stored(db: psycopg.Connection) -> dict[tuple[str, str], str | list[str]]:
    out: dict = {("kv", k): v for k, v in db.execute(f"select key, value from val.kv where {ALIVE}") if family("kv", k) != "locks"}
    for k, v in db.execute(f"select key, value from val.kv_list where {ALIVE} order by id"):
        out.setdefault(("list", k), []).append(v)
    return out


def check_tables(db: psycopg.Connection) -> None:
    if not db.execute("select to_regclass('val.kv') is not null and to_regclass('val.kv_list') is not null and to_regclass('val.copied') is not null").fetchone()[0]:
        raise Stop("The database has no val tables yet. Run migrate first.")


def put(db: psycopg.Connection, kind: str, key: str, value: str | list[str], ms: int | None) -> None:
    until = "now() + %s * interval '1 millisecond'"
    if kind == "kv":
        db.execute(f"insert into val.kv (key, value, expires_at) values (%s, %s, {until}) on conflict (key) do update "
                   "set value = excluded.value, expires_at = excluded.expires_at", (key, value, ms))
        return
    db.execute("delete from val.kv_list where key = %s", (key,))
    for v in value:
        db.execute(f"insert into val.kv_list (key, value, expires_at) values (%s, %s, {until})", (key, v, ms))


def take(db: psycopg.Connection, kind: str, key: str) -> None:
    db.execute(f"delete from val.{'kv' if kind == 'kv' else 'kv_list'} where key = %s", (key,))


# --- commands ---

def migrate(db, _a, _env) -> int:
    for f in sorted(MIGRATIONS.glob("*.sql")):
        db.execute(f.read_text())
        print(f"applied {f.name}")
    db.commit()
    rows = db.execute("select c.relname, c.relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace "
                      "where n.nspname = 'val' and c.relkind = 'r' order by 1").fetchall()
    for name, on in rows:
        print(f"  val.{name}: row level security {'on' if on else 'OFF'}")
    return 0 if rows and all(on for _, on in rows) else 1


def copy(db, a, env) -> int:
    """Brings the database up to date with the old store. What has changed here since the last copy is left alone."""
    check_tables(db)
    db.execute("lock table val.kv, val.kv_list in share row exclusive mode")  # the site can read meanwhile, and waits to write
    source, here = Old(env).read(), stored(db)
    before = {(kind, k): h for kind, k, h in db.execute("select kind, key, hash from val.copied")}
    did: dict[str, Counter] = {}
    left_alone = []

    def note(what, kind, key):
        did.setdefault(what, Counter())[f"{kind} {family(kind, key)}"] += 1

    for (kind, key), (value, ms) in source.items():
        id_, now, was = (kind, key), here.get((kind, key)), before.get((kind, key))
        new = digest(value)
        if now == value:
            note("same already", kind, key)
        elif (now is None and was is None) or (now is not None and digest(now) == was):
            put(db, kind, key, value, ms)
            note("added" if now is None else "updated", kind, key)
        elif was == new:
            note("newer here, kept", kind, key)
            continue
        elif kind == "list" and now is not None:  # both have new entries: keep them all
            put(db, kind, key, value + [v for v in now if v not in value], ms)
            note("lists joined", kind, key)
        else:
            left_alone.append(id_)
            note("CHANGED IN BOTH, kept what's here", kind, key)
            continue
        db.execute("insert into val.copied (kind, key, hash) values (%s, %s, %s) on conflict (kind, key) do update set hash = excluded.hash", (kind, key, new))
    for id_, was in before.items():
        if id_ not in source and id_ in here and digest(here[id_]) == was:
            take(db, *id_)
            note("gone from the old store, removed", *id_)
        if id_ not in source:
            db.execute("delete from val.copied where kind = %s and key = %s", id_)
    for what, n in sorted(did.items()):
        print(f"{what}: {n.total()}")
        for f, c in sorted(n.items()):
            print(f"    {c:6}  {f}")
    if not did:
        print("The old store is empty.")
    if left_alone:
        print(f"A PERSON MUST LOOK at {len(left_alone)} that changed in both. Nothing was overwritten here"
              + (":" if a.show_keys else ". --show-keys names them (they can hold phone numbers)."))
        if a.show_keys:
            print(*(f"    {k}" for _, k in left_alone), sep="\n")
    if a.write:
        db.commit()
        print("Saved.")
    else:
        db.rollback()
        print("DRY RUN: nothing was saved. Add --write to save it.")
    return 3 if left_alone else 0


def compare(db, a, env) -> int:
    """Counts and contents, side by side. 0 only when everything in the old store is here and the same."""
    check_tables(db)
    old = Old(env)
    source, here = old.read(), stored(db)
    differ = [i for i in source if here.get(i) != source[i][0]]
    if differ:  # some may only have expired, or changed, since
        again = old.read([k for _, k in differ])
        here = stored(db)
        for i in differ:
            source.pop(i) if i not in again else source.update({i: again[i]})
    missing = [i for i in source if i not in here]
    other = [i for i in source if i in here and here[i] != source[i][0]]
    extra = [i for i in here if i not in source]
    count = lambda ids: Counter(f"{kind} {family(kind, k)}" for kind, k in ids)  # noqa: E731
    rows = [count(x) for x in (source, here, missing, other, extra)]
    print(f"{'':44}{'old':>7}{'new':>7}{'missing':>9}{'differs':>9}{'only new':>10}")
    for f in sorted(set().union(*rows)):
        print(f"{f:44}{rows[0][f]:7}{rows[1][f]:7}{rows[2][f]:9}{rows[3][f]:9}{rows[4][f]:10}")
    print(f"{'TOTAL':44}{len(source):7}{len(here):7}{len(missing):9}{len(other):9}{len(extra):10}")
    if a.show_keys:
        for name, ids in (("missing", missing), ("differs", other), ("only new", extra)):
            for _, k in ids:
                print(f"{name}: {k}")
    ok = not (missing or other or extra)
    print("MATCH: both stores hold the same." if ok else "NOT THE SAME.")
    return 0 if ok else 1


def write_backup(db, folder: Path, ref: str) -> Path:
    folder = folder.expanduser().resolve()
    if any((p / ".git").exists() for p in (folder, *folder.parents)):
        raise Stop("That folder is inside a git repo. Backups hold customers' details: choose another.")
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    db.rollback()
    db.execute("set transaction isolation level repeatable read read only")  # one moment in time
    at = db.execute("select now()").fetchone()[0]
    file = folder / f"val-{ref}-{at.astimezone(dt.timezone.utc):%Y%m%d-%H%M%S}.jsonl"
    n, partial = Counter(), file.with_suffix(".partial")
    with os.fdopen(os.open(partial, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w", encoding="utf-8") as f:
        f.write(json.dumps({"val-backup": 1, "at": at.isoformat(), "project": ref}) + "\n")
        for table, order in (("kv", "key"), ("kv_list", "id")):
            for k, v, until in db.execute(f"select key, value, expires_at from val.{table} where {ALIVE} order by {order}"):
                f.write(json.dumps([table, k, v, until and until.isoformat()]) + "\n")
                n[table] += 1
        f.write(json.dumps({"end": dict(n)}) + "\n")
        f.flush()
        os.fsync(f.fileno())
    partial.rename(file)
    db.rollback()
    print(f"Backed up {n['kv']} records and {n['kv_list']} list entries to {file}")
    return file


def backup(db, a, _env) -> int:
    check_tables(db)
    write_backup(db, a.path, a.project)
    return 0


def restore(db, a, _env) -> int:
    check_tables(db)
    try:
        lines = [json.loads(x) for x in a.path.expanduser().read_text(encoding="utf-8").splitlines()]
        head, rows, end = lines[0], lines[1:-1], lines[-1]["end"]
        whole = head["val-backup"] == 1 and Counter(r[0] for r in rows) == Counter(end)
    except (ValueError, KeyError, IndexError, TypeError):
        whole = False
    if not whole:
        raise Stop("That file isn't a complete backup. Nothing was changed.")
    print(f"Backup of {head['project']} from {head['at']}: {end.get('kv', 0)} records, {end.get('kv_list', 0)} list entries.")
    has = db.execute("select (select count(*) from val.kv) + (select count(*) from val.kv_list)").fetchone()[0]
    if has and not a.replace:
        raise Stop(f"The database already holds {has} rows. Add --replace to put the backup in their place.")
    if has and a.write:
        print("First, what's there now:")
        write_backup(db, a.path.expanduser().resolve().parent, f"{a.project}-before-restore")
    db.execute("lock table val.kv, val.kv_list in access exclusive mode")
    db.execute("delete from val.kv")
    db.execute("delete from val.kv_list")
    for table, k, v, until in rows:
        db.execute(f"insert into val.{table} (key, value, expires_at) values (%s, %s, %s)", (k, v, until))
    got = {t: db.execute(f"select count(*) from val.{t}").fetchone()[0] for t in ("kv", "kv_list")}
    if got != {"kv": end.get("kv", 0), "kv_list": end.get("kv_list", 0)}:
        raise Stop("The counts don't match. Nothing was changed.")
    if a.write:
        db.commit()
        print("Restored.")
    else:
        db.rollback()
        print("DRY RUN: nothing was changed. Add --write to restore it.")
    return 0


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--env", required=True, type=Path, help="the file with the settings")
    p.add_argument("--project", required=True, help="the Supabase project's ref, to be sure it's the right one")
    p.add_argument("--show-keys", action="store_true", help="list the keys that differ (they can hold phone numbers)")
    sub = p.add_subparsers(dest="do", required=True)
    sub.add_parser("migrate")
    sub.add_parser("copy").add_argument("--write", action="store_true")
    sub.add_parser("compare")
    sub.add_parser("backup").add_argument("path", type=Path)
    r = sub.add_parser("restore")
    r.add_argument("path", type=Path), r.add_argument("--write", action="store_true"), r.add_argument("--replace", action="store_true")
    a = p.parse_args(argv)
    t = time.monotonic()
    try:
        if not a.env.expanduser().is_file():
            raise Stop(f"There's no settings file at {a.env}.")
        env = dotenv_values(a.env.expanduser())
        with connect(env, a.project) as db:
            code = {"migrate": migrate, "copy": copy, "compare": compare, "backup": backup, "restore": restore}[a.do](db, a, env)
        print(f"({time.monotonic() - t:.0f} s)")
        return code
    except Stop as e:
        print(f"STOPPED: {e}", file=sys.stderr)
    except psycopg.Error as e:
        print(f"STOPPED: the database refused or didn't answer ({type(e).__name__}: {e}). Nothing was saved.", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    sys.exit(main())
