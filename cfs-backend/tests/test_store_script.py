"""scripts/store.py: the copy from the old store, the comparison, backup and restore. Everything is made up; the old
store is a stand-in here that answers only reads."""
import contextlib
import importlib.util
import io
import json
import re
import stat
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from app.store import kv
from tests import pg

BACKEND = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("store_script", BACKEND / "scripts/store.py")
script = importlib.util.module_from_spec(spec)
spec.loader.exec_module(script)


class OldStore:
    """Answers Upstash's REST pipeline from a dict: {key: str, or list as LRANGE gives it}."""

    def __init__(self):
        self.data, self.ttl, self.asked = {}, {}, set()
        outer = self

        class Rest(BaseHTTPRequestHandler):
            def do_POST(self):
                assert self.path == "/pipeline" and self.headers["Authorization"] == "Bearer read-only"
                cmds = json.loads(self.rfile.read(int(self.headers["content-length"])))
                body = json.dumps([outer.answer(*c) for c in cmds]).encode()
                self.send_response(200), self.send_header("content-length", str(len(body))), self.end_headers()
                self.wfile.write(body)

            def log_message(self, *_):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Rest)
        self.url = f"http://127.0.0.1:{self.server.server_port}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def answer(self, cmd, *a):
        self.asked.add(cmd)
        v = self.data.get(a[0]) if cmd != "SCAN" else None
        match cmd:
            case "SCAN":  # in pages, and one key twice, as Redis may
                keys, at = sorted(self.data), int(a[0])
                return {"result": [str(at + 5) if at + 5 < len(keys) else "0", keys[max(0, at - 1):at + 5]]}
            case "TYPE":
                return {"result": "none" if v is None else "list" if isinstance(v, list) else "string" if isinstance(v, str) else "hash"}
            case "GET":
                return {"result": v}
            case "LRANGE":
                return {"result": v}
            case "PTTL":
                return {"result": -2 if v is None else self.ttl.get(a[0], -1)}
        return {"error": f"NOPERM {cmd}"}


@unittest.skipUnless(pg.BIN and kv.__dict__.get("_mem") is not None, "needs Postgres installed, and app.store.kv as it is")
class Script(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pg, cls.old = pg.Postgres(), OldStore()

    @classmethod
    def tearDownClass(cls):
        cls.old.server.shutdown(), cls.old.server.server_close(), cls.pg.stop()

    def setUp(self):
        self.dir = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.env = self.dir / "settings"
        self.env.write_text(f"POSTGRES_URL={self.pg.url}\nKV_REST_API_URL={self.old.url}\nKV_REST_API_READ_ONLY_TOKEN=read-only\nKV_REST_API_TOKEN=can-write\n")
        self.pg.run("truncate val.kv, val.kv_list, val.copied")
        p = self.pg.patch()
        p.start(), self.addCleanup(p.stop)
        self.old.data = {
            "club:account:a1": '{"id": "a1", "first": "Zo\\u00eb \\ud83c\\udf35"}', "club:account-phone:6025550101": '"a1"', "club:accounts": ["a2", "a1"],
            "club:order:VL-1": '{"id": "VL-1"}', "club:order:VL-2": '{"id": "VL-2"}', "club:orders:index": ["VL-2", "VL-1"], "club:orders:of:a1": ["VL-2", "VL-1"],
            "club:admin:log": ["e2", "e1"], "club:admin:log:e1": "{}", "club:sms:inbox:6025550101": ['"first"', '"second"'],
            "club:member:session:x": '"a1"', "club:codes:tries:q": "3", "club:sms:seen:m1": "1", "club:pilot:lock": "1", "club:cart:a1": '{"v": 1}',
        }
        self.old.ttl = {"club:member:session:x": 3_600_000, "club:codes:tries:q": 60_000, "club:sms:seen:m1": 60_000, "club:sms:inbox:6025550101": 600_000}
        self.old.asked.clear()

    def go(self, *a, project="local"):
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            code = script.main(["--env", str(self.env), "--project", project, *a])
        self.said = out.getvalue()
        self.assertNotIn("6025550101", self.said)
        return code

    def test_copy_keeps_values_order_and_expiry(self):
        self.assertEqual(self.go("compare"), 1)
        self.assertEqual(self.go("copy"), 0)
        self.assertIn("DRY RUN", self.said)
        self.assertEqual(self.pg.run("select (select count(*) from val.kv), (select count(*) from val.copied)"), [(0, 0)])
        self.assertEqual(self.go("copy", "--write"), 0)
        self.assertEqual(self.go("compare"), 0, self.said)
        self.assertIn("MATCH", self.said)
        self.assertEqual([kv.ids("club:orders:index", 9), kv.ids("club:accounts", 9), kv.pop_all("club:sms:inbox:6025550101")], [["VL-2", "VL-1"], ["a2", "a1"], ["first", "second"]])
        self.assertEqual([kv.fetch("club:account:a1")["first"], kv.incr("club:codes:tries:q", 60), kv.claim("club:sms:seen:m1", 60)], ["Zoë 🌵", 4, False])
        left = dict(self.pg.run("select key, extract(epoch from expires_at - now())::int from val.kv"))
        self.assertAlmostEqual(left["club:member:session:x"], 3600, delta=30)
        self.assertIsNone(left["club:order:VL-1"])
        self.assertNotIn("club:pilot:lock", left)
        self.assertLessEqual(self.old.asked, script.Old.READS)

    def test_again_brings_what_is_new_and_never_overwrites_what_changed_here(self):
        self.go("copy", "--write")
        # the new site has been used
        kv.save("club:order:VL-1", {"id": "VL-1", "status": "out"}), kv.save("club:cart:a1", {"v": 2}), kv.delete("club:member:session:x")
        kv.create({"club:order:VL-9": {}}, {"club:orders:index": "VL-9"})
        # and somebody was still on the old one
        self.old.data |= {"club:order:VL-3": '{"id": "VL-3"}', "club:orders:index": ["VL-3", "VL-2", "VL-1"], "club:order:VL-2": '{"id": "VL-2", "status": "packed"}', "club:cart:a1": '{"v": 5}'}
        del self.old.data["club:admin:log:e1"]
        self.old.data["club:codes:tries:q"] = "4"  # a counter that went on there
        del self.old.data["club:sms:seen:m1"]  # and something used up there
        self.assertEqual(self.go("copy", "--write"), 3)  # a person has to look
        self.assertIn("CHANGED IN BOTH, kept what's here: 1", self.said)
        self.assertIn("A PERSON MUST LOOK at 1", self.said)
        self.assertEqual([kv.fetch("club:codes:tries:q"), kv.fetch("club:sms:seen:m1")], [4, None])
        self.assertEqual([kv.fetch("club:order:VL-1")["status"], kv.fetch("club:order:VL-2")["status"], kv.fetch("club:order:VL-3")["id"]], ["out", "packed", "VL-3"])
        self.assertEqual([kv.fetch("club:cart:a1"), kv.fetch("club:member:session:x"), kv.fetch("club:admin:log:e1")], [{"v": 2}, None, None])
        self.assertEqual(kv.ids("club:orders:index", 9), ["VL-9", "VL-3", "VL-2", "VL-1"])
        now = self.pg.run("select key, value from val.kv order by 1"), self.pg.run("select key, value from val.kv_list order by key, id")
        self.go("copy", "--write")  # a third time changes nothing
        self.assertEqual((self.pg.run("select key, value from val.kv order by 1"), self.pg.run("select key, value from val.kv_list order by key, id")), now)

    def test_compare_finds_one_wrong_value(self):
        self.go("copy", "--write")
        kv.save("club:order:VL-1", {"id": "VL-1x"})
        self.assertEqual(self.go("compare"), 1)
        self.assertIn("NOT THE SAME", self.said)
        self.go("copy", "--write")
        self.pg.run("delete from val.kv_list where value = 'VL-1'")
        self.assertEqual(self.go("compare"), 1)

    def test_it_stops_at_anything_it_does_not_know(self):
        self.old.data["club:new-list"] = ["x"]
        self.assertEqual(self.go("copy", "--write"), 2)
        self.old.data["club:new-list"] = 5
        self.assertEqual(self.go("copy", "--write"), 2)
        self.assertEqual(self.pg.run("select count(*) from val.kv"), [(0,)])

    def test_the_wrong_project_is_refused(self):
        for do in (("migrate",), ("copy", "--write"), ("compare",), ("backup", str(self.dir))):
            self.assertEqual(self.go(*do, project="abcdefghij"), 2)
            self.assertIn("Nothing was done", self.said)
        self.assertEqual(script.project("postgres://postgres.abc:p@aws-0-us-east-1.pooler.supabase.com:6543/postgres"), "abc")
        self.assertEqual(script.project("postgres://postgres:p@db.abc.supabase.co:5432/postgres"), "abc")

    def test_backup_and_restore(self):
        self.go("copy", "--write")
        kv.save("gone", 1, 60)
        self.pg.run("update val.kv set expires_at = now() - interval '1 second' where key = 'gone'")
        rows = "select key, value, expires_at from val.kv where key <> 'gone' order by 1", "select key, value, expires_at from val.kv_list order by key, id"
        was = [self.pg.run(q) for q in rows]
        self.assertEqual(self.go("backup", str(self.dir / "b")), 0, self.said)
        file, = (self.dir / "b").iterdir()
        self.assertEqual(stat.S_IMODE(file.stat().st_mode), 0o600)
        kv.save("club:order:VL-1", "spoiled"), kv.delete("club:orders:index")
        self.assertEqual(self.go("restore", str(file)), 2)
        self.assertIn("--replace", self.said)
        self.assertEqual(self.go("restore", str(file), "--replace"), 0)
        self.assertEqual(kv.fetch("club:order:VL-1"), "spoiled")  # only a dry run
        self.assertEqual(self.go("restore", str(file), "--replace", "--write"), 0, self.said)
        self.assertEqual([self.pg.run(q) for q in rows], was)
        self.assertEqual(kv.ids("club:orders:index", 9), ["VL-2", "VL-1"])
        self.assertEqual(len(list((self.dir / "b").iterdir())), 2)  # what was there before is kept too
        self.pg.run("truncate val.kv, val.kv_list")
        self.assertEqual(self.go("restore", str(file), "--write"), 0)
        self.assertEqual([self.pg.run(q) for q in rows], was)

    def test_a_cut_off_backup_is_refused(self):
        self.go("copy", "--write"), self.go("backup", str(self.dir / "b"))
        file, = (self.dir / "b").iterdir()
        file.write_text("\n".join(file.read_text().splitlines()[:-3]))
        self.assertEqual(self.go("restore", str(file), "--replace", "--write"), 2)
        self.assertEqual(kv.fetch("club:order:VL-1"), {"id": "VL-1"})

    def test_backups_stay_out_of_the_repo(self):
        self.assertEqual(self.go("backup", str(BACKEND / "x")), 2)


class Families(unittest.TestCase):
    def test_every_kind_of_key_in_the_code_is_known(self):
        found = set()
        for f in (BACKEND / "app").rglob("*.py"):
            found |= set(re.findall(r"""["'](club:[a-z:-]+)""", f.read_text()))
        self.assertGreater(len(found), 40)
        known = script.RECORDS + script.LISTS_NEWEST_FIRST + script.QUEUES
        self.assertEqual({k for k in found if k not in known and not k.endswith(":lock") and "NOT KNOWN" in script.family("kv", k + "x")}, set())


if __name__ == "__main__":
    unittest.main()
