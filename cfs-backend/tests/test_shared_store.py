"""The hosted store path, on a real Postgres on this machine (skipped when Postgres isn't installed)."""
import os
import signal
import subprocess
import sys
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest import mock

import psycopg

from app.store import kv, orders
from tests import pg


def at_once(n, f):
    with ThreadPoolExecutor(n) as pool:
        return list(pool.map(lambda _: f(), range(n)))


@unittest.skipUnless(pg.BIN and kv.__dict__.get("_mem") is not None, "needs Postgres installed, and app.store.kv as it is")
class Shared(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pg = pg.Postgres()

    @classmethod
    def tearDownClass(cls):
        cls.pg.stop()

    def setUp(self):
        for p in (self.pg.patch(), mock.patch.object(orders, "_moved", [False])):
            p.start()
            self.addCleanup(p.stop)
        self.pg.run("truncate val.kv, val.kv_list")

    def expire(self):
        """Everything with an end is now past it."""
        self.pg.run("update val.kv set expires_at = now() - interval '1 second' where expires_at is not null")
        self.pg.run("update val.kv_list set expires_at = now() - interval '1 second' where expires_at is not null")

    def test_orders_placed_at_once_are_all_kept(self):
        with ThreadPoolExecutor(10) as pool:
            made = list(pool.map(lambda n: orders.add({"member": "scott", "lines": [], "total": n})["id"], range(30)))
        self.assertEqual({o["id"] for o in orders.all_orders()}, set(made))
        self.assertEqual(len(orders.of("scott")), 30)

    def test_changes_to_one_order_at_once_all_count(self):
        oid = orders.add({"member": "scott", "lines": [], "total": 1})["id"]
        with ThreadPoolExecutor(10) as pool:
            list(pool.map(lambda n: orders.mark(oid, f"step{n}"), range(10)))
        self.assertEqual(len(orders.get(oid)["steps"]), 10)

    def test_changes_at_once_to_something_new_all_count(self):
        at_once(12, lambda: kv.change("n", lambda v: (v or 0) + 1, 60))
        self.assertEqual(kv.fetch("n"), 12)

    def test_the_old_single_list_is_moved_once_and_kept(self):
        old = [{"id": f"VL-3000{n}", "member": "scott", "status": "delivered", "lines": [], "placed_at": 10 - n} for n in range(4)]
        kv.save(orders.OLD, old)
        self.assertEqual([o["id"] for o in orders.all_orders()], [o["id"] for o in old])
        orders._moved[0] = False
        self.assertEqual(len(orders.all_orders()), 4)
        self.assertEqual(kv.fetch(orders.OLD + ":before-2026-12"), old)

    def test_a_lost_connection_is_an_error_and_loses_nothing(self):
        oid = orders.add({"member": "scott", "lines": [], "total": 1})["id"]
        with mock.patch.object(kv, "URL", "postgresql://postgres@127.0.0.1:1/postgres"):
            for go in (orders.all_orders, lambda: orders.mark(oid, "x"), lambda: kv.incr("n", 5), lambda: kv.claim("c", 5), lambda: kv.fetch("x"),
                       lambda: kv.fetch_all(["x"]), lambda: kv.save("x", 1), lambda: kv.create({"x": 1}), lambda: kv.push("q", 1, 5),
                       lambda: kv.pop_all("q"), lambda: kv.length("q"), lambda: kv.ids("l", 5), lambda: kv.lock("x").__enter__()):
                self.assertRaises(kv.Unavailable, go)
            self.assertEqual(kv.get("x", "nothing"), "nothing")
        self.assertEqual([o["id"] for o in orders.all_orders()], [oid])

    def test_a_connection_that_died_while_idle_costs_one_error_at_most(self):
        kv.save("x", 1)
        self.pg.run("select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'val'")
        self.assertRaises(kv.Unavailable, kv.fetch, "x")
        self.assertEqual(kv.fetch("x"), 1)
        self.pg.run("select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'val'")
        with mock.patch.object(kv, "IDLE_S", 0):
            self.assertEqual(kv.fetch("x"), 1)  # idle too long: replaced without trying it

    def test_a_database_that_stops_answering_is_given_up_on(self):
        with mock.patch.object(kv, "ANSWER_S", 1):
            kv.save("x", 1)
            pid = self.pg.run("select pid from pg_stat_activity where application_name = 'val'")[0][0]
            os.kill(pid, signal.SIGSTOP)
            try:
                t = time.monotonic()
                self.assertRaises(kv.Unavailable, kv.fetch, "x")
                self.assertLess(time.monotonic() - t, 6)
            finally:
                os.kill(pid, signal.SIGCONT)

    def test_a_slow_statement_is_stopped_by_the_database(self):
        with mock.patch.object(kv, "_LIMIT", "set local statement_timeout = 200; "):
            self.assertRaisesRegex(kv.Unavailable, "QueryCanceled", kv._sql, "select pg_sleep(5)")
        self.assertEqual(kv._sql("show statement_timeout")[0][0], "8s")

    def test_counts_and_claims_expire(self):
        self.assertEqual([kv.incr("n", 60), kv.incr("n", 60)], [1, 2])
        self.assertEqual([kv.claim("c", 60), kv.claim("c", 60)], [True, False])
        self.expire()
        self.assertEqual([kv.incr("n", 60), kv.claim("c", 60)], [1, True])

    def test_one_claim_wins_and_every_count_counts(self):
        for _ in range(5):
            self.assertEqual(sum(at_once(12, lambda: kv.claim("c", 60))), 1)
            self.expire()  # and again over the expired one
        self.assertEqual(sorted(at_once(12, lambda: kv.incr("n", 60))), list(range(1, 13)))

    def test_expired_things_are_gone_and_get_cleared(self):
        kv.save("a", 1, 60), kv.save("b", 2, 60), kv.save("b", 3), kv.push("q", 1, 60)
        self.expire()
        self.assertEqual([kv.fetch("a", "-"), kv.fetch("b"), kv.fetch_all(["a", "b"]), kv.length("q"), kv.pop_all("q")], ["-", 3, [None, 3], 0, []])
        self.assertEqual(kv.change("a", lambda v: [v], 60), [None])
        self.expire()
        self.assertTrue(kv.create({"a": 5}))
        self.assertEqual(kv.fetch("a"), 5)
        self.expire()
        with mock.patch("random.random", return_value=0):
            kv.claim("c", 60)
        self.assertEqual([self.pg.run("select key from val.kv order by 1"), self.pg.run("select * from val.kv_list")], [[("a",), ("b",), ("c",)], []])

    def test_create_is_all_or_nothing(self):
        kv.save("taken", 1)
        self.assertFalse(kv.create({"new": 1, "taken": 2}, {"l": "new"}))
        self.assertEqual([kv.fetch("new"), kv.fetch("taken"), kv.ids("l", 9)], [None, 1, []])
        for i in range(5):  # the same two keys, asked for in either order
            with ThreadPoolExecutor(12) as pool:
                won = list(pool.map(lambda n: kv.create({f"{k}{i}": n for k in ("ab" if n % 2 else "ba")}, {f"l{i}": str(n)}), range(12)))
            self.assertEqual([sum(won), kv.ids(f"l{i}", 9)], [1, [str(won.index(True))]])

    def test_lists_and_queues(self):
        for n in "123":
            kv.create({n: n}, {"l": n})
            kv.push("q", {"n": n}, 60)
        self.assertEqual([kv.ids("l", 2), kv.length("q")], [["3", "2"], 3])
        self.assertEqual([kv.pop_all("q", 2), kv.pop_all("q")], [[{"n": "1"}, {"n": "2"}], [{"n": "3"}]])
        kv.delete("l")
        self.assertEqual(kv.ids("l", 2), [])
        for n in range(20):
            kv.push("q", n, 60)
        self.assertEqual(sorted(sum(at_once(6, lambda: kv.pop_all("q", 5)), [])), list(range(20)))  # each one taken once

    def test_a_lock_is_held_by_one(self):
        most, now = [0], [0]

        def work():
            with kv.lock("k"):
                now[0] += 1
                most[0] = max(most[0], now[0])
                time.sleep(0.01)
                now[0] -= 1

        at_once(8, work)
        self.assertEqual(most[0], 1)

    def test_any_text_a_customer_can_type_comes_back_the_same(self):
        for v in ("50% off %s", "it's; drop table val.kv --", "nul \0 end", "\ud83d alone", "🌵 ñ \\ \" '", [], 0, "", None, False):
            kv.save("x%s'", v)
            self.assertEqual(kv.fetch("x%s'", "missing"), v)

    def test_the_keys_a_browser_can_hold_open_nothing(self):
        kv.save("club:order:1", {"phone": "6025550101"})
        tables = self.pg.run("select c.relname, c.relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'val' and c.relkind = 'r'")
        self.assertEqual(sorted(tables), [("copied", True), ("kv", True), ("kv_list", True)])
        self.assertEqual(self.pg.run("select * from pg_policies where schemaname = 'val'"), [])
        for role in ("anon", "authenticated", "service_role"):
            for q in ("select * from val.kv", "select * from val.kv_list", "select * from val.copied", "insert into val.kv values ('a', '1')", "delete from val.kv"):
                with self.assertRaises(psycopg.errors.InsufficientPrivilege):
                    self.pg.run(f"set role {role}; {q}")
        # and if somebody grants it by mistake one day, there is still no row to see
        self.pg.run("grant usage on schema val to anon; grant all on all tables in schema val to anon")
        try:
            with psycopg.connect(self.pg.url, autocommit=True) as c:
                c.execute("set role anon")
                self.assertEqual(c.execute("select * from val.kv").fetchall(), [])
        finally:
            self.pg.run("revoke all on all tables in schema val from anon; revoke all on schema val from anon")

    def test_the_migrations_can_run_again(self):
        kv.save("x", 1)
        self.pg.migrate()
        self.assertEqual(kv.fetch("x"), 1)

    def test_ready_says_when_the_tables_are_missing(self):
        kv.ready()
        self.pg.run("alter schema val rename to away")
        try:
            self.assertRaisesRegex(RuntimeError, "supabase/migrations", kv.ready)
        finally:
            self.pg.run("alter schema away rename to val")


class Settings(unittest.TestCase):
    def test_vercel_without_a_database_refuses_to_start(self):
        r = subprocess.run([sys.executable, "-c", "import app.store.kv"], capture_output=True, text=True, env={**os.environ, "VERCEL": "1", "POSTGRES_URL": ""})
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("POSTGRES_URL isn't set", r.stderr)

    def test_the_address_as_vercel_gives_it(self):
        self.assertEqual(kv._dsn("postgres://postgres.abc:p%40w@aws-0-us-east-1.pooler.supabase.com:6543/postgres?sslmode=require&supa=base-pooler.x"),
                         "postgres://postgres.abc:p%40w@aws-0-us-east-1.pooler.supabase.com:6543/postgres?sslmode=require")
        self.assertIn("sslmode=require", kv._dsn("postgres://u:p@db.example.com:6543/postgres"))
        self.assertNotIn("sslmode", kv._dsn("postgres://u@127.0.0.1:5432/postgres"))
