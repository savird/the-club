"""Messages arriving over a WebSocket. Nothing is really texted; Redis is a small stand-in on this machine."""
import asyncio
import contextlib
import queue
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest import mock

from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.agent import shop
from app.api import live as api_live
from app.channels import sms_bridge
from app.main import app
from app.store import kv, live, messages, orders
from tests import people


class Socket(unittest.TestCase):
    def setUp(self):
        assert not kv.SHARED and sms_bridge.DRY_RUN
        people.fresh(), people.add("scott", "idris")
        sms_bridge.state.update(outbox=[])
        self.token = people.driver("d1")["x-driver-session"]
        self.h = {"x-driver-session": self.token}
        self.o = orders.add({"member": "scott", "customer": {"first": "Scott", "last": "Tester"}, "lines": [{"id": next(iter(shop.BY_ID)), "qty": 1}], "total": 20,
                             "address_line": people.HOME["scott"], "address_at": people.AT["scott"]})
        self.id = self.o["id"]
        self.api = TestClient(app)
        self.api.__enter__()  # one event loop for everything, as on the server
        self.addCleanup(self.api.__exit__, None, None, None)
        self.step("accept")

    def step(self, action, **kw):
        self.api.post(f"/driver/d1/orders/{self.id}", headers=self.h, json={"action": action, **kw}).raise_for_status()

    def member(self, who="scott", k=""):
        cookie = {"cookie": f"val_member={people.session(who)['x-member-session']}"} if who else {}
        return self.api.websocket_connect(f"/api/live/orders/{self.id}?k={k}", headers=cookie)

    def driver(self, did="d1", token=None):
        return self.api.websocket_connect(f"/api/live/driver/{did}/orders/{self.id}", headers={"cookie": f"val_driver={token or self.token}"})

    def says(self, text):
        return self.api.post(f"/driver/d1/orders/{self.id}/messages", headers=self.h, json={"text": text})

    def code(self, connection):
        with connection as ws, self.assertRaises(WebSocketDisconnect) as e:
            while True:
                ws.receive_json()
        return e.exception.code

    def test_both_sides_at_once(self):
        with self.member() as page, self.driver() as phone:
            self.assertEqual(page.receive_json(), {"messages": [], "open": True})
            phone.receive_json()
            began = time.monotonic()
            self.says("I'm outside.")
            self.assertEqual(page.receive_json()["messages"][-1]["text"], "I'm outside.")
            phone.receive_json()
            self.api.post(f"/orders/{self.id}/messages", headers=people.session("scott"), json={"text": "Coming!"})
            self.assertEqual(phone.receive_json()["messages"][-1]["text"], "Coming!")
            self.assertLess(time.monotonic() - began, api_live.LOOK_S / 2)  # the signal did it, not the regular look
            self.assertEqual(sms_bridge.state["outbox"], [])  # they had it on screen
        self.gone("member")
        self.says("Still here?")
        self.assertEqual(len(sms_bridge.state["outbox"]), 1)  # texted as soon as they've left

    def gone(self, side):
        """Wait until the server knows they've left. Shorter than messages.HERE_S, so running out by itself doesn't count."""
        end = time.monotonic() + messages.HERE_S - 4
        while messages.watching(self.id, side):
            self.assertLess(time.monotonic(), end, f"the {side} still counts as watching")
            time.sleep(0.02)

    def test_leaving_in_the_middle_of_a_look(self):
        """The connection is cut while a look is still running: it must not mark them as here again afterwards.
        On a busy server there's no free thread either, and leaving still has to be noted."""
        for threads in (8, 1):
            with self.subTest(threads=threads):
                self.api.portal.call(self.use_threads, threads)
                self.leave_during_a_look()

    async def use_threads(self, n):
        asyncio.get_running_loop().set_default_executor(ThreadPoolExecutor(n))

    def leave_during_a_look(self):
        sms_bridge.state.update(outbox=[])
        put, looking = kv.put, threading.Event()

        def slow(key, *a):
            if key.endswith(":member"):
                looking.set()
                time.sleep(0.2)
            put(key, *a)

        with self.member() as page:
            page.receive_json()
            with mock.patch.object(kv, "put", slow):
                live.tell(self.id)
                self.assertTrue(looking.wait(5))
                page.__exit__(None, None, None)
                time.sleep(0.4)  # past the end of that look
            page.exit_stack = contextlib.ExitStack()  # already closed
        self.gone("member")
        self.says("Are you there?")
        self.assertEqual(len(sms_bridge.state["outbox"]), 1)

    def test_only_these_two(self):
        self.assertEqual(self.code(self.member("idris")), api_live.GONE)
        self.assertEqual(self.code(self.member(None)), api_live.GONE)
        self.assertEqual(self.code(self.driver("d2")), api_live.GONE)
        self.assertEqual(self.code(self.driver(token="made-up")), api_live.GONE)
        with self.member(None, self.o["key"]) as page:
            self.assertTrue(page.receive_json()["open"])

    def test_a_disabled_driver_or_a_new_password_closes_the_chat_at_once(self):
        from app.channels import team
        from app.store import admins
        owner = admins.get("6025550101")
        for cut in (lambda: team.set_driver_password(owner, "d1", "amber-harbor-19"), lambda: team.set_driver_active(owner, "d1", False)):
            with self.driver(token=people.driver("d1")["x-driver-session"]) as phone:
                phone.receive_json()
                began = time.monotonic()
                asyncio.run(cut())
                with self.assertRaises(WebSocketDisconnect) as e:
                    phone.receive_json()
            self.assertEqual(e.exception.code, api_live.GONE)
            self.assertLess(time.monotonic() - began, api_live.LOOK_S / 2)

    def test_ends_with_the_order(self):
        for a in ("at_store", "picked_up", "arrived"):
            self.step(a)
        self.step("delivered", id_check={"valid_id": True, "age_21": True, "name_match": True, "dob": "1990-01-01"})
        self.assertEqual(self.code(self.member()), api_live.FINISHED)

    def test_time_limit(self):
        with mock.patch.object(api_live, "LASTS_S", -1):
            self.assertEqual(self.code(self.member()), 1000)


class BetweenCopies(unittest.TestCase):
    """Another copy of the backend publishes; the listener here is woken through the subscription."""

    def test_signal(self):
        said: queue.Queue = queue.Queue()
        asked = []

        class Redis(BaseHTTPRequestHandler):
            def do_POST(self):
                asked.append((self.path, self.headers["Authorization"], self.headers["Accept"]))
                self.send_response(200), self.send_header("Content-Type", "text/event-stream"), self.end_headers()
                self.wfile.write(b"data: subscribe,club:live,1\n\n"), self.wfile.flush()
                while (oid := said.get()) is not None:
                    self.wfile.write(f"data: message,club:live,{oid}\n\n".encode()), self.wfile.flush()

            def log_message(self, *_):
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), Redis)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)

        async def go():
            with live.listen("VL-1") as mine, live.listen("VL-2") as other:
                await asyncio.wait_for(asyncio.gather(mine.wait(), other.wait()), 5)  # subscribed
                await asyncio.sleep(0.1)
                mine.clear(), other.clear()
                said.put("VL-1")
                await asyncio.wait_for(mine.wait(), 5)
                self.assertFalse(other.is_set())

        with mock.patch.multiple(kv, SHARED=True, URL=f"http://127.0.0.1:{server.server_port}", TOKEN="t"):
            asyncio.run(go())
            said.put("VL-3"), said.put(None)
            for _ in range(100):
                if live._reader is None:
                    break
                time.sleep(0.05)
        self.assertIsNone(live._reader)  # nobody listening: the subscription is closed
        self.assertEqual(asked, [("/subscribe/club:live", "Bearer t", "text/event-stream")])


if __name__ == "__main__":
    unittest.main()
