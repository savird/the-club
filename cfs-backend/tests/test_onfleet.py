"""Onfleet and the stop order, against a stand-in for Onfleet. Nothing reaches the real one."""
import hashlib
import hmac
import json
import time
import unittest
from unittest import mock

from fastapi.testclient import TestClient

from app.channels import onfleet, sms_bridge
from app.core import stops
from app.main import app
from app.store import kv, orders
from tests import people

api = TestClient(app)
ID_OK = {"valid_id": True, "age_21": True, "name_match": True, "dob": "1990-01-01"}
SECRET = "ab" * 32
VAL = stops.VAL_AT
NEAR, MIDDLE, FAR = [VAL[0], VAL[1] + 0.02], [VAL[0], VAL[1] + 0.05], [VAL[0], VAL[1] + 0.09]


class Fake:
    """Enough of Onfleet: tasks, who has them, and each driver's list."""

    def __init__(self):
        self.tasks, self.lists, self.on_duty, self.down = {}, {"w1": [], "w2": []}, False, False

    def __call__(self, method, path, body=None):
        if self.down:
            raise onfleet.OnfleetError("Couldn't reach Onfleet.")
        p = path.split("?")[0].strip("/").split("/")
        if p[0] == "workers":
            return [{"id": w, "name": w, "vehicle": {}} for w in self.lists]
        if p[0] == "organization":
            return {"id": "org"}
        if p[0] == "containers":
            at, ids = body["tasks"][0], body["tasks"][1:]
            rest = [t for t in self.lists[p[2]] if t not in ids]
            self.lists[p[2]] = rest[:at] + ids + rest[at:]
            return {}
        if method == "POST" and len(p) == 1:
            t = f"t{len(self.tasks) + 1}"
            self.tasks[t] = {"id": t, "worker": None, "state": 0, **body}
            return self.tasks[t]
        t = self.tasks[p[1]]
        if p[-1] == "complete":
            if not self.on_duty:
                raise onfleet.OnfleetError("Onfleet said 412", 412)
            t.update(state=3, done=body["completionDetails"])
        elif method == "PUT":
            self.lists = {w: [x for x in l if x != t["id"]] for w, l in self.lists.items()}
            t["worker"] = body["container"].get("worker")
            if t["worker"]:
                self.lists[t["worker"]].append(t["id"])
        elif method == "DELETE":
            del self.tasks[t["id"]]
            self.lists = {w: [x for x in l if x != t["id"]] for w, l in self.lists.items()}
        return t


class Base(unittest.TestCase):
    def setUp(self):
        assert not kv.SHARED and sms_bridge.DRY_RUN and not onfleet.ENABLED
        people.fresh(), people.add("scott")
        sms_bridge.state.update(outbox=[])
        onfleet._drivers.update(at=0.0, list=[])
        self.addCleanup(lambda: onfleet._drivers.update(at=0.0, list=[]))
        self.of = Fake()
        for p in (mock.patch.object(onfleet, "ENABLED", True), mock.patch.object(onfleet, "_call", self.of), mock.patch.object(onfleet, "WEBHOOK_SECRET", SECRET)):
            p.start()
            self.addCleanup(p.stop)
        self.h = {f"d{n}": people.driver(f"d{n}", onfleet=f"w{n}") for n in (1, 2)}

    def order(self, at=NEAR, day="Today", slot="7:00–8:00 PM"):
        import asyncio

        from app.agent import shop
        from app.channels import delivery
        o = orders.add({"member": "scott", "customer": {"first": "Scott", "last": "Tester"}, "lines": [{"id": next(iter(shop.BY_ID)), "qty": 1}], "total": 20,
                        "payment": {"status": "authorized"}, "day": day, "slot": slot, "address_line": people.HOME["scott"], "address_at": at})
        return asyncio.run(delivery.dispatch(o))["id"]

    def step(self, oid, action, did="d1", **kw):
        r = api.post(f"/driver/{did}/orders/{oid}", headers=self.h[did], json={"action": action, **kw})
        self.assertEqual(r.status_code, 200, r.text)

    def active(self, did="d1"):
        return [o["id"] for o in api.get(f"/driver/{did}/board", headers=self.h[did]).json()["active"]]

    def task(self, oid):
        return orders.get(oid)["onfleet"]["task"]

    def hook(self, oid, trigger, **data):
        raw = json.dumps({"triggerId": trigger, "taskId": self.task(oid), "data": {"task": data}}).encode()
        sig = hmac.new(bytes.fromhex(SECRET), raw, hashlib.sha512).hexdigest()
        return api.post("/onfleet/webhook", content=raw, headers={"x-onfleet-signature": sig}).json()


class Stops(Base):
    def test_nearest_first_in_both_whatever_order_they_came(self):
        far, near, middle = self.order(FAR), self.order(NEAR), self.order(MIDDLE)
        for oid in (far, near, middle):
            self.step(oid, "accept")
        want = [near, middle, far]
        self.assertEqual(self.active(), want)
        self.assertEqual(self.of.lists["w1"], [self.task(x) for x in want])
        loaded = []
        for _ in want:  # all three bags leave Val together
            oid = self.active()[0]
            self.step(oid, "at_store"), self.step(oid, "picked_up")
            loaded.append(oid)
        self.assertEqual(loaded, want)
        for i, oid in enumerate(want):
            self.assertEqual(self.active(), want[i:])
            self.step(oid, "arrived"), self.step(oid, "delivered", id_check=ID_OK)
        self.assertEqual(self.of.lists["w1"], [])

    def test_earlier_window_first_and_a_new_order_waits(self):
        late, soon = self.order(NEAR, slot="8:00–9:00 PM"), self.order(FAR, slot="6:00–7:00 PM")
        tomorrow = self.order(NEAR, day="Tomorrow", slot="11:00 AM–12:00 PM")
        for oid in (tomorrow, late, soon):
            self.step(oid, "accept")
        self.assertEqual(self.active(), [soon, late, tomorrow])
        self.step(soon, "at_store"), self.step(soon, "picked_up")
        self.assertEqual(self.active()[0], soon)  # a later window isn't loaded with it
        new = self.order(NEAR, slot="6:00–7:00 PM")
        self.step(new, "accept")
        self.assertEqual(self.active()[0], soon)  # already on the road

    def test_the_door_comes_first(self):
        a, b = self.order(FAR), self.order(NEAR)
        for oid in (a, b):
            self.step(oid, "accept"), self.step(oid, "at_store")
        for oid in (a, b):
            self.step(oid, "picked_up")
        self.step(a, "arrived")
        self.assertEqual(self.active(), [a, b])

    def test_many_stops_and_unknown_addresses(self):
        o = [{"id": str(i), "status": "confirmed", "address_at": [VAL[0], VAL[1] + i / 100], "driver_at": -i} for i in range(1, 13)]
        self.assertEqual([x["id"] for x in stops.plan(o)], [str(i) for i in range(1, 13)])
        began = time.monotonic()
        self.assertEqual([x["id"] for x in stops.plan([{"id": "?", "status": "confirmed", "address_at": None}] + o[:9])], [*map(str, range(1, 10)), "?"])
        self.assertLess(time.monotonic() - began, 0.5)

    def test_windows(self):
        at = 1798333200.0  # 2026-12-26 18:00 in Arizona
        o = {"placed_at": at, "day": "Today", "slot": "7:00–8:00 PM"}
        self.assertEqual(stops.window(o), (at + 3600, at + 7200))
        self.assertEqual(stops.window({**o, "day": "Tomorrow", "slot": "11:00 AM–12:00 PM"}), (at + 17 * 3600, at + 18 * 3600))
        self.assertEqual(stops.window({**o, "slot": "11am - 1pm"}), (at - 7 * 3600, at - 5 * 3600))
        self.assertIsNone(stops.window({**o, "slot": ""}))


class Sync(Base):
    def deliver(self, oid):
        for a in ("accept", "at_store", "picked_up", "arrived"):
            self.step(oid, a)
        self.step(oid, "delivered", id_check=ID_OK)

    def test_window_is_sent(self):
        oid = self.order(day="Tomorrow", slot="2:00–3:00 PM")
        t, (opens, closes) = self.of.tasks[self.task(oid)], stops.window(orders.get(oid))
        self.assertEqual((t["completeAfter"], t["completeBefore"]), (opens * 1000, closes * 1000))
        with mock.patch.object(time, "time", return_value=closes + 60):  # a time that's gone is left out
            self.assertNotIn("completeBefore", onfleet.task_body(orders.get(oid), None, []))

    def test_delivered_here_closes_it_there(self):
        oid = self.order()
        t = self.task(oid)
        self.of.on_duty = True
        self.deliver(oid)
        self.assertTrue(self.of.tasks[t]["done"]["success"])
        self.assertEqual(orders.get(oid)["onfleet"]["closed"], "completed")

    def test_driver_not_in_onfleets_app(self):
        oid = self.order()
        t = self.task(oid)
        self.deliver(oid)
        self.assertNotIn(t, self.of.tasks)
        self.assertEqual((orders.get(oid)["status"], orders.get(oid)["onfleet"]["closed"]), ("delivered", "removed"))

    def test_onfleet_down_never_stops_a_delivery(self):
        oid = self.order()
        for a in ("accept", "at_store", "picked_up", "arrived"):
            self.step(oid, a)
        self.of.down = True
        onfleet._drivers.update(at=0.0, list=[])  # a server that has just started
        self.step(oid, "delivered", id_check=ID_OK)
        o = orders.get(oid)
        self.assertTrue(o["status"] == "delivered" and o["trip_report"] and "Still open" in o["onfleet"]["error"])

    def test_returned(self):
        oid = self.order()
        self.of.on_duty = True
        for a in ("accept", "at_store", "picked_up", "arrived"):
            self.step(oid, a)
        self.step(oid, "undeliverable", reason="no_id")
        self.assertFalse(self.of.tasks[self.task(oid)]["done"]["success"])


class Webhooks(Base):
    def test_onfleet_cannot_deliver(self):
        oid = self.order()
        self.step(oid, "accept")
        self.hook(oid, 0)
        self.assertEqual(orders.get(oid)["status"], "confirmed")
        for a in ("at_store", "picked_up", "arrived"):
            self.step(oid, a)
        n = len(sms_bridge.state["outbox"])
        self.hook(oid, 3, completionDetails={"success": True})
        o = orders.get(oid)
        self.assertEqual((o["status"], o.get("trip_report")), ("out", None))
        self.assertIn("without an ID check", o["onfleet"]["error"])
        self.assertEqual(len(sms_bridge.state["outbox"]), n)
        r = api.post(f"/driver/d1/orders/{oid}", headers=self.h["d1"], json={"action": "delivered"})
        self.assertEqual(r.status_code, 400)  # nor can the app, without the ID check
        self.step(oid, "delivered", id_check=ID_OK)
        self.assertFalse(self.hook(oid, 3, completionDetails={"success": True})["applied"])  # its own echo

    def test_assigned_in_onfleet(self):
        oid = self.order()
        onfleet.assign(self.task(oid), "w2")
        self.hook(oid, 9)
        self.assertEqual(orders.get(oid)["driver"]["id"], "d2")
        self.hook(oid, 10)  # a late "unassigned" from before
        self.assertEqual(orders.get(oid)["driver"]["id"], "d2")
        self.step(oid, "at_store", did="d2"), self.step(oid, "picked_up", did="d2")
        onfleet.assign(self.task(oid), "w1")
        self.hook(oid, 9)
        self.assertEqual(orders.get(oid)["driver"]["id"], "d2")  # they have the bag
        self.assertIn("after pickup", orders.get(oid)["onfleet"]["error"])

    def test_someone_in_onfleet_who_isnt_linked(self):
        oid = self.order()
        self.of.lists["w9"] = []
        onfleet.assign(self.task(oid), "w9")
        self.hook(oid, 9)
        self.assertIsNone(orders.get(oid)["driver"])
        self.assertIn("isn't linked", orders.get(oid)["onfleet"]["error"])

    def test_a_driver_with_no_link_delivers_all_the_same(self):
        self.h["d3"] = people.driver("d3")
        oid = self.order()
        self.step(oid, "accept", did="d3")
        self.assertIsNone(self.of.tasks[self.task(oid)]["worker"])
        self.hook(oid, 10)  # Onfleet says nobody has it, which is right there
        self.assertEqual(orders.get(oid)["driver"]["id"], "d3")
        for a in ("at_store", "picked_up", "arrived"):
            self.step(oid, a, did="d3")
        self.step(oid, "delivered", did="d3", id_check=ID_OK)
        self.assertEqual(orders.get(oid)["status"], "delivered")

    def test_unsigned_is_refused(self):
        self.assertEqual(api.post("/onfleet/webhook", content=b"{}").status_code, 401)


if __name__ == "__main__":
    unittest.main()
