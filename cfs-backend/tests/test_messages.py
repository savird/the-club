"""Messages between the driver and the member. Nothing is really texted."""
import unittest
from unittest import mock

from fastapi.testclient import TestClient

from app.agent import shop
from app.channels import sms_bridge
from app.core import driver_auth
from app.main import app
from app.store import kv, messages, orders
from tests import people

api = TestClient(app)


class Messages(unittest.TestCase):
    def setUp(self):
        assert not kv.SHARED and sms_bridge.DRY_RUN
        people.fresh(), people.add("scott", "idris")
        sms_bridge.state.update(outbox=[])
        p = mock.patch.object(sms_bridge, "_link_base", lambda: "https://val.example")
        p.start(), self.addCleanup(p.stop)
        self.h = {"x-driver-session": driver_auth.start("6025550160")}
        self.o = orders.add({"member": "scott", "customer": {"first": "Scott", "last": "Tester"}, "lines": [{"id": next(iter(shop.BY_ID)), "qty": 1}], "total": 20,
                             "address_line": people.HOME["scott"], "address_at": people.AT["scott"]})
        self.id = self.o["id"]

    def step(self, action, **kw):
        api.post(f"/driver/d1/orders/{self.id}", headers=self.h, json={"action": action, **kw}).raise_for_status()

    def driver(self, text=None, did="d1", **kw):
        path = f"/driver/{did}/orders/{self.id}/messages"
        return api.post(path, headers=self.h, json={"text": text, **kw}) if text is not None else api.get(path, headers=self.h)

    def member(self, text=None, who="scott", k="", **kw):
        path, h = f"/orders/{self.id}/messages?k={k}", people.session(who) if who else {}
        return api.post(path, headers=h, json={"text": text, **kw}) if text is not None else api.get(path, headers=h)

    def unread(self):
        o = api.get("/driver/d1/board", headers=self.h).json()["active"][0]
        return o["unread"], o["last_message"]

    def test_both_ways(self):
        self.assertEqual(self.member("hello").status_code, 409)  # no driver yet
        self.step("accept")
        r = self.driver("I'm outside.")
        self.assertEqual([(m["from"], m["name"], m["text"]) for m in r.json()["messages"]], [("driver", "Marco", "I'm outside.")])
        out = sms_bridge.state["outbox"]
        self.assertEqual((len(out), out[0]["to"]), (1, people.PHONES["scott"]))
        self.assertIn('"I\'m outside."', out[0]["text"])
        self.assertIn(f"https://val.example/orders/{self.id}?k={self.o['key']}", out[0]["text"])
        self.assertEqual(self.unread(), (0, None))
        self.member("Gate code is 4412")
        self.assertEqual(self.unread(), (1, "Gate code is 4412"))
        got = self.driver()
        self.assertNotIn("602555", got.text)  # no phone numbers
        self.assertEqual(self.unread(), (0, None))
        self.driver("Thanks!")  # the member has just been on the page: no text
        self.assertEqual(len(out), 1)
        self.assertEqual(len(self.member().json()["messages"]), 3)

    def test_only_these_two(self):
        self.step("accept")
        self.driver("Hi")
        self.assertEqual(self.member(who="idris").status_code, 404)
        self.assertEqual(self.member("x", who="idris").status_code, 404)
        self.assertEqual(self.member(who=None).status_code, 404)
        self.assertEqual(self.member(who=None, k=self.o["key"]).status_code, 200)  # the texted link
        self.assertEqual(self.driver(did="d2").status_code, 409)
        self.assertEqual(api.get(f"/driver/d1/orders/{self.id}/messages").status_code, 401)

    def test_closes_when_delivered(self):
        self.step("accept")
        self.driver("Hi")
        for a in ("at_store", "picked_up", "arrived"):
            self.step(a)
        self.assertTrue(self.member().json()["open"])
        self.step("delivered", id_check={"valid_id": True, "age_21": True, "name_match": True, "dob": "1990-01-01"})
        r = self.member().json()
        self.assertEqual((r["open"], len(r["messages"])), (False, 1))
        for send in (self.driver, self.member):
            self.assertEqual(send("late").status_code, 409)

    def test_retry_blank_and_flood(self):
        self.step("accept")
        for _ in range(2):
            self.driver("Hi", key="a1")
        self.assertEqual((len(self.driver().json()["messages"]), len(sms_bridge.state["outbox"])), (1, 1))
        self.assertEqual(self.driver("   ").status_code, 409)
        self.assertEqual(self.driver("x" * 501).status_code, 422)
        codes = [self.member(str(i)).status_code for i in range(messages.PER_MINUTE + 1)]
        self.assertEqual(codes[-1], 409)
        self.assertEqual(set(codes[:-1]), {200})


if __name__ == "__main__":
    unittest.main()
