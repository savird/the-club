"""The hosted store path, against a real Redis on this machine (skipped when redis-server isn't installed).
A small server here speaks Upstash's REST format, so app/store/kv.py runs exactly as it does when hosted."""
import json
import shutil
import socket
import subprocess
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest import mock

from app.store import kv, orders


def _free() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _ask(port: int, cmd: list[str]):
    with socket.create_connection(("127.0.0.1", port), timeout=5) as s:
        f = s.makefile("rb")
        s.sendall(b"*%d\r\n" % len(cmd) + b"".join(b"$%d\r\n%s\r\n" % (len(b), b) for b in (c.encode() for c in cmd)))

        def read():
            line = f.readline()[:-2]
            kind, rest = line[:1], line[1:]
            if kind == b"$":
                return None if rest == b"-1" else f.read(int(rest) + 2)[:-2].decode()
            if kind == b"*":
                return None if rest == b"-1" else [read() for _ in range(int(rest))]
            if kind == b"-":
                raise ValueError(rest.decode())
            return int(rest) if kind == b":" else rest.decode()

        return read()


@unittest.skipUnless(shutil.which("redis-server"), "redis-server isn't installed")
class Shared(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.port, cls.dir = _free(), tempfile.mkdtemp()
        cls.redis = subprocess.Popen(["redis-server", "--port", str(cls.port), "--bind", "127.0.0.1", "--save", "", "--dir", cls.dir], stdout=subprocess.DEVNULL)
        for _ in range(100):
            try:
                _ask(cls.port, ["PING"])
                break
            except OSError:
                time.sleep(0.05)
        port = cls.port

        class Rest(BaseHTTPRequestHandler):
            def do_POST(self):
                try:
                    code, out = 200, {"result": _ask(port, json.loads(self.rfile.read(int(self.headers["content-length"]))))}
                except ValueError as e:
                    code, out = 400, {"error": str(e)}
                body = json.dumps(out).encode()
                self.send_response(code)
                self.send_header("content-length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *_a):
                pass

        cls.rest = ThreadingHTTPServer(("127.0.0.1", 0), Rest)
        threading.Thread(target=cls.rest.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.rest.shutdown()
        cls.rest.server_close()
        cls.redis.terminate()
        cls.redis.wait()
        shutil.rmtree(cls.dir)

    def setUp(self):
        for p in (mock.patch.multiple(kv, SHARED=True, URL=f"http://127.0.0.1:{self.rest.server_port}", TOKEN="t"), mock.patch.object(orders, "_moved", [False])):
            p.start()
            self.addCleanup(p.stop)
        _ask(self.port, ["FLUSHALL"])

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

    def test_the_old_single_list_is_moved_once_and_kept(self):
        old = [{"id": f"VL-3000{n}", "member": "scott", "status": "delivered", "lines": [], "placed_at": 10 - n} for n in range(4)]
        kv.save(orders.OLD, old)
        self.assertEqual([o["id"] for o in orders.all_orders()], [o["id"] for o in old])
        orders._moved[0] = False
        self.assertEqual(len(orders.all_orders()), 4)
        self.assertEqual(kv.fetch(orders.OLD + ":before-2026-12"), old)

    def test_a_lost_connection_is_an_error_and_loses_nothing(self):
        oid = orders.add({"member": "scott", "lines": [], "total": 1})["id"]
        with mock.patch.object(kv, "URL", "http://127.0.0.1:1"):
            for go in (orders.all_orders, lambda: orders.mark(oid, "x"), lambda: kv.incr("n", 5), lambda: kv.claim("c", 5)):
                self.assertRaises(kv.Unavailable, go)
        self.assertEqual([o["id"] for o in orders.all_orders()], [oid])

    def test_counts_and_claims_expire(self):
        self.assertEqual([kv.incr("n", 60), kv.incr("n", 60)], [1, 2])
        self.assertGreater(_ask(self.port, ["TTL", "n"]), 0)
        self.assertEqual([kv.claim("c", 60), kv.claim("c", 60)], [True, False])
