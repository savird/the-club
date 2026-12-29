"""A throwaway Postgres on this machine with the real migrations, for tests of the hosted store path."""
import glob
import os
import shutil
import signal
import socket
import subprocess
import tempfile
import time
from pathlib import Path
from unittest import mock

import psycopg

from app.store import kv

MIGRATIONS = Path(__file__).resolve().parents[2] / "supabase/migrations"
BIN = next((os.path.dirname(p) for p in [shutil.which("initdb"), *glob.glob("/usr/lib/postgresql/*/bin/initdb")] if p), None)


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class Postgres:
    def __init__(self):
        self.dir, self.port = tempfile.mkdtemp(prefix="val-pg-"), free_port()
        env = {**os.environ, "LC_ALL": "C"}
        subprocess.run([f"{BIN}/initdb", "-D", self.dir, "-U", "postgres", "-A", "trust", "-E", "UTF8", "--no-sync"], check=True, stdout=subprocess.DEVNULL, env=env)
        self.proc = subprocess.Popen([f"{BIN}/postgres", "-D", self.dir, "-p", str(self.port), "-c", "listen_addresses=127.0.0.1",
                                      "-c", "unix_socket_directories=", "-c", "fsync=off"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=env)
        self.url = f"postgresql://postgres@127.0.0.1:{self.port}/postgres"
        for _ in range(200):
            try:
                self.run("select 1")
                break
            except psycopg.OperationalError:
                time.sleep(0.05)
        # the roles Supabase has: the keys a browser can hold act as the first two
        self.run("create role anon; create role authenticated; create role service_role bypassrls")
        self.migrate()

    def migrate(self):
        for f in sorted(MIGRATIONS.glob("*.sql")):
            self.run(f.read_text())

    def run(self, sql: str, *args):
        with psycopg.connect(self.url, autocommit=True, connect_timeout=3) as c:
            cur = c.execute(sql, args or None)
            return cur.fetchall() if cur.description else []

    def patch(self):
        return mock.patch.multiple(kv, SHARED=True, URL=self.url)

    def stop(self):
        while kv._free:
            kv._free.pop()[2].close()
        self.proc.send_signal(signal.SIGINT)
        self.proc.wait()
        shutil.rmtree(self.dir)


def behind_everything() -> None:
    """Puts a throwaway Postgres behind app.store.kv for a whole run (VAL_TEST_STORE=postgres). kv.SHARED stays False, as
    the tests ask before they start; kv._mem and the others show what's in the tables."""
    import atexit
    import importlib.util

    db = Postgres()
    atexit.register(db.stop)
    spec = importlib.util.spec_from_file_location("app.store.kv_postgres", kv.__file__)
    real = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(real)
    real.SHARED, real.URL, real.Unavailable = True, db.url, kv.Unavailable
    atexit.register(lambda: [c.close() for _, _, c in real._free])
    ask, clock = real._sql, time.time

    def on_the_tests_clock(q, *args):  # some tests move time.time forward: the database's clock goes with it
        ahead = time.time() - clock()
        return ask(q.replace("now()", f"(now() + interval '{ahead:.0f} seconds')") if abs(ahead) > 1 else q, *args)

    real._sql = on_the_tests_clock
    for name in ("get", "put", "fetch", "fetch_all", "save", "claim", "change", "create", "ids", "delete", "lock", "push", "pop_all", "length", "incr"):
        setattr(kv, name, getattr(real, name))

    class Rows(dict):
        def __init__(self, empty, rows):
            super().__init__(rows)
            self.empty = empty

        def clear(self):
            real._sql(self.empty)

        def pop(self, key, *default):
            real.delete(key)
            return super().pop(key, *default)

    def look(name):
        if name == "_mem":
            return Rows("delete from val.kv", real._sql(f"select key, value from val.kv where {real._ALIVE}"))
        if name == "_mem_exp":
            return Rows("update val.kv set expires_at = null", real._sql("select key, extract(epoch from expires_at)::float from val.kv where expires_at is not null"))
        if name == "_mem_lists":
            return Rows("delete from val.kv_list", real._sql("select key, json_agg(value) from val.kv_list group by key"))
        raise AttributeError(name)

    del kv._mem, kv._mem_exp, kv._mem_lists
    kv.__getattr__ = look
