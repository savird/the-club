"""Messages arriving over a WebSocket. Nothing is really texted."""
import asyncio
import contextlib
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest import mock

from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.agent import shop
from app.api import live as api_live
from app.channels import sms_bridge
from app.main import app
from app.store import cart_store, kv, live, messages, orders, realtime
from tests import people
from tests.fake_realtime import PUBLIC, SECRET, Realtime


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


class Signals(unittest.TestCase):
    """What goes through Supabase Realtime, against a stand-in on this machine."""

    def setUp(self):
        self.rt = Realtime().start()
        self.addCleanup(self.rt.stop)
        p = mock.patch.multiple(realtime, URL=self.rt.url, SECRET=SECRET, PUBLIC=PUBLIC, ON=True, _rest_until=[0.0])
        p.start(), self.addCleanup(p.stop)
        people.fresh(), people.add("scott", "idris")

    def until(self, true):
        end = time.monotonic() + 8
        while not true():
            self.assertLess(time.monotonic(), end)
            time.sleep(0.02)

    def test_an_order_signal_from_another_copy_wakes_only_that_order(self):
        async def go():
            with live.listen("VL-1") as mine, live.listen("VL-2") as other:
                await asyncio.wait_for(asyncio.gather(mine.wait(), other.wait()), 8)  # connected
                mine.clear(), other.clear()
                await asyncio.to_thread(realtime.changed, realtime.topic("copies", ""), {"o": realtime.topic("order", "VL-1")})
                await asyncio.wait_for(mine.wait(), 5)
                self.assertFalse(other.is_set())

        asyncio.run(go())
        self.until(lambda: live._reader is None and not self.rt.joined)  # nobody listening: disconnected

    def test_a_lost_connection_is_made_again(self):
        errors, connected = [OSError("gone"), KeyError("odd")], threading.Event()

        def follow(_topic, _heard, wanted):
            if errors:
                raise errors.pop(0)
            connected.set()
            while wanted():
                time.sleep(0.02)

        async def go():
            with mock.patch.object(realtime, "follow", follow):
                with live.listen("VL-1"):
                    self.assertTrue(await asyncio.to_thread(connected.wait, 12))
                await asyncio.to_thread(self.until, lambda: live._reader is None)

        with self.assertLogs("val.live", "WARNING"):
            asyncio.run(asyncio.wait_for(go(), 25))

    def test_every_cart_change_is_signalled_and_says_nothing_about_it(self):
        a, b = list(shop.BY_ID)[:2]
        mine = {"topic": realtime.topic("cart", "scott"), "event": "changed", "payload": {}}
        for change in (lambda: cart_store.apply("scott", "add", a, 2, source="sms"), lambda: cart_store.apply("scott", "set", a, 1, source="admin"),
                       lambda: cart_store.replace("scott", [{"id": b, "qty": 1}], source="web"),
                       lambda: cart_store.order_placed("scott", {"id": "VL-1"}, source="sms")):
            self.rt.sent.clear()
            change()
            self.assertEqual(self.rt.sent, [mine])
        self.rt.sent.clear()
        cart_store.apply("scott", "remove", a, 0, source="sms")  # wasn't there
        cart_store.replace("scott", [], source="web")  # already empty
        self.assertEqual(self.rt.sent, [])
        live.tell("VL-77")
        self.assertNotIn("VL-77", str(self.rt.sent))
        self.assertNotIn("scott", str(self.rt.sent))

    def test_a_page_is_told_only_its_own_topic(self):
        api = TestClient(app)
        got = {who: api.get("/cart", headers=people.session(who)).json()["live"] for who in ("scott", "idris")}
        self.assertEqual(got["scott"], {"url": self.rt.url, "key": PUBLIC, "topic": realtime.topic("cart", "scott")})
        self.assertNotEqual(got["scott"]["topic"], got["idris"]["topic"])
        self.assertNotIn(SECRET, str(got))
        self.assertEqual(api.get("/cart").status_code, 401)

    def test_realtime_being_down_never_stops_a_cart_change(self):
        with mock.patch.object(realtime, "URL", "http://127.0.0.1:1"), self.assertLogs("val.realtime", "WARNING") as said:
            for _ in range(3):
                cart_store.apply("scott", "add", next(iter(shop.BY_ID)), 1, source="sms")
        self.assertEqual(cart_store.lines("scott")[0]["qty"], 3)
        self.assertEqual(len(said.output), 1)  # it isn't tried again at once

    def test_off_when_not_set_up(self):
        with mock.patch.object(realtime, "ON", False):
            cart_store.apply("scott", "add", next(iter(shop.BY_ID)), 1, source="sms")
            self.assertIsNone(TestClient(app).get("/cart", headers=people.session("scott")).json()["live"])
        self.assertEqual(self.rt.sent, [])


if __name__ == "__main__":
    unittest.main()
