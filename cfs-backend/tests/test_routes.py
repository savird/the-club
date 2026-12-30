"""Pilot-day routes: the split, sending, holding orders back, one pickup for a route, and the narrowing delivery time."""
import datetime as dt
import time
from unittest import mock

from app.channels import driver_push, routes, sms_bridge
from app.core import geocode, stops
from app.store import kv, orders, pilot_rules
from tests import people
from tests.test_admin_access import OWNER, Base, api
from tests.test_pilot import PID

START = pilot_rules.DEFAULTS["pickup"]["location"]
WEST, EAST = [[-112.2 - i / 100, 33.45] for i in range(5)], [[-111.8 + i / 100, 33.42] for i in range(5)]


def at(hour, minute=0):
    return mock.patch.object(time, "time", return_value=dt.datetime(2027, 6, 7, hour, minute, tzinfo=stops.AZ).timestamp())


def az(t):
    return dt.datetime.fromtimestamp(t, stops.AZ).strftime("%H:%M")


class Routes(Base):
    def setUp(self):
        super().setUp()
        for p in (mock.patch.dict(kv._mem_exp, clear=True), mock.patch.object(geocode, "find", return_value=None)):
            p.start()
            self.addCleanup(p.stop)
        self.now(10)
        self.h = self.sign_in(OWNER)
        self.d1, self.d2 = people.driver("d1"), people.driver("d2")
        pilot_rules.save({"on": True})
        self.oids = [self.order(p) for pair in zip(WEST, EAST) for p in pair]

    def now(self, h, m=0):
        if getattr(self, "clock", None):
            self.clock.stop()
        self.clock = at(h, m)
        self.clock.start()
        c = self.clock
        self.addCleanup(lambda: c.stop() if c is self.clock else None)

    def order(self, spot, **kw):
        return orders.add({"member": "scott", "customer": {"first": "Scott", "last": "Tester"}, "slot": "11am - 1pm", "address_line": "1 Test St",
                           "address_label": "Home", "address_at": spot, "lines": [{"id": PID, "qty": 1}], "promo": "PILOT", **kw})["id"]

    def plan(self, ds=("d1", "d2"), rs=None):
        return api.post("/admin/routes/plan", headers=self.h, json={"drivers": list(ds), **({"routes": rs} if rs else {})})

    def groups(self, p):
        return [{"driver": r["driver"]["id"], "orders": [s["id"] for s in r["stops"]]} for r in p["routes"]]

    def send(self, groups, text=False):
        return api.post("/admin/routes/send", headers=self.h, json={"routes": groups, "text": text})

    def board(self, did):
        return api.get(f"/driver/{did}/board", headers={"d1": self.d1, "d2": self.d2}[did]).json()

    def test_ten_orders_split_five_and_five_by_side_of_town(self):
        p = self.plan().json()
        self.assertEqual([len(r["stops"]) for r in p["routes"]], [5, 5])
        self.assertEqual({frozenset(s["location"][0] < -112 for s in r["stops"]) for r in p["routes"]}, {frozenset({True}), frozenset({False})})
        west = next(r for r in p["routes"] if r["stops"][0]["location"][0] < -112)
        self.assertEqual([s["location"] for s in west["stops"]], WEST)
        self.assertEqual(az(p["leave_at"]), "11:00")
        self.assertTrue(all(b - a == 3600 for r in p["routes"] for a, b in [s["between"] for s in r["stops"]]))
        self.assertFalse(any(orders.get(i)["driver"] for i in self.oids))  # nothing changed yet

    def test_odd_many_and_unknown_addresses(self):
        self.order([-112.1, 33.5])
        self.assertEqual(sorted(len(r["stops"]) for r in self.plan().json()["routes"]), [5, 6])
        lost = self.order(None)
        p = self.plan().json()
        self.assertEqual([len(r["stops"]) for r in p["routes"]], [6, 6])
        self.assertIn(lost, [r["stops"][-1]["id"] for r in p["routes"]])
        self.assertEqual(len(self.plan(["d1"]).json()["routes"][0]["stops"]), 12)

    def test_an_address_without_a_spot_is_looked_up_and_kept(self):
        oid = self.order(None)
        with mock.patch.object(geocode, "find", return_value=[-112.0, 33.4]):
            self.plan()
        self.assertEqual(orders.get(oid)["address_at"], [-112.0, 33.4])

    def test_only_todays_waiting_orders(self):
        api.patch(f"/orders/{self.oids[0]}", headers=self.h)
        orders.update(self.oids[0], status="canceled")
        self.now(10)
        with mock.patch.object(time, "time", return_value=time.time() - 86400):
            old = self.order(WEST[0])
        ids = [i for g in self.groups(self.plan().json()) for i in g["orders"]]
        self.assertEqual(len(ids), 9)
        self.assertNotIn(old, ids)

    def test_held_orders_are_not_offered_and_cannot_be_taken(self):
        self.assertEqual(self.board("d1")["offers"], [])
        r = api.post(f"/driver/d1/orders/{self.oids[0]}", headers=self.d1, json={"action": "accept"})
        self.assertEqual(r.status_code, 409)
        with mock.patch.object(driver_push, "_tell") as tell:
            driver_push.offer(orders.get(self.oids[0]))
        tell.assert_not_called()
        pilot_rules.save({"on": False})
        self.assertEqual(len(self.board("d1")["offers"]), 10)

    def test_send_gives_each_driver_only_their_route(self):
        g = self.groups(self.plan().json())
        with mock.patch.object(driver_push, "_tell") as tell, mock.patch.object(sms_bridge, "_send") as text:
            r = self.send(g, text=True).json()
        self.assertEqual((r["texted"], r["problems"]), (10, []))
        self.assertEqual([c.args[1] for c in tell.call_args_list], ["route", "route"])
        self.assertIn("should arrive between", text.call_args.args[1])
        for x in g:
            a = self.board(x["driver"])["active"]
            self.assertEqual([o["id"] for o in a], x["orders"])
            self.assertEqual([(o["route"]["n"], o["route"]["of"]) for o in a], [(n, 5) for n in range(1, 6)])
        with mock.patch.object(sms_bridge, "_send") as text:
            self.assertEqual(self.send(g, text=True).json()["texted"], 0)  # nothing new to tell

    def test_moving_a_stop_after_sending(self):
        g = self.groups(self.plan().json())
        self.send(g)
        moved = g[0]["orders"].pop()
        g[1]["orders"].append(moved)
        self.assertEqual([len(r["stops"]) for r in self.plan(rs=g).json()["routes"]], [4, 6])
        self.send(g)
        self.assertEqual([len(self.board(d)["active"]) for d in ("d1", "d2")], [4, 6])
        self.assertEqual(self.board("d2")["active"][0]["route"]["of"], 6)

    def test_bad_requests(self):
        g = self.groups(self.plan().json())
        self.assertEqual(self.plan(["nobody"]).status_code, 400)
        self.assertEqual(self.plan(["d1", "d1"]).status_code, 400)
        self.assertEqual(self.send([]).status_code, 400)
        self.assertEqual(self.send([g[0], {"driver": "d2", "orders": g[0]["orders"][:1]}]).status_code, 400)
        orders.update(g[0]["orders"][0], status="canceled")
        self.assertEqual(self.send(g).status_code, 409)
        self.assertEqual(api.post("/admin/routes/plan", json={"drivers": ["d1"]}).status_code, 401)

    def test_one_pickup_then_the_range_narrows(self):
        g = self.groups(self.plan().json())
        self.send(g)
        mine, me = g[0]["orders"], people.session("scott")
        see = lambda i: api.get(f"/orders/{i}", headers=me).json()
        self.assertEqual(see(mine[1])["between"][1] - see(mine[1])["between"][0], 3600)
        step = lambda a, ids, h=self.d1, d="d1": api.post(f"/driver/{d}/route", headers=h, json={"action": a, "orders": ids})
        self.now(11)
        self.assertEqual(step("picked_up", mine).status_code, 409)  # not at the store yet
        self.assertEqual(step("at_store", mine, self.d2, "d2").status_code, 409)
        self.assertEqual(step("at_store", mine).json(), {"ok": True})
        self.assertEqual(step("picked_up", mine).json(), {"ok": True})
        self.assertEqual(step("picked_up", mine).json(), {"ok": True})
        self.assertEqual({orders.get(i)["status"] for i in mine}, {"out"})
        self.assertEqual([o["id"] for o in self.board("d1")["active"]], mine)
        o = see(mine[1])
        self.assertEqual((o["between"][1] - o["between"][0], o["eta"]), (1800, None))
        early = o["between"]
        self.now(12, 30)  # the first door is long overdue
        self.assertGreater(see(mine[1])["between"][0], early[0])
        api.post(f"/driver/d1/orders/{mine[0]}", headers=self.d1, json={"action": "arrived"})
        self.assertIsNone(see(mine[0]).get("between"))
        api.post(f"/driver/d1/orders/{mine[0]}", headers=self.d1, json={"action": "delivered", "id_check": {"valid_id": True, "age_21": True, "name_match": True}})
        self.assertEqual([o["id"] for o in self.board("d1")["active"]], mine[1:])

    def test_a_canceled_stop_drops_off_and_a_new_driver_starts_clean(self):
        g = self.groups(self.plan().json())
        self.send(g)
        orders.update(g[0]["orders"][2], status="canceled")
        self.assertEqual(len(self.board("d1")["active"]), 4)
        api.patch(f"/admin/orders/{g[0]['orders'][0]}", headers=self.h, json={"driver": "d2"})
        self.assertNotIn("route", orders.get(g[0]["orders"][0]))

    def test_the_pickup_place_can_be_moved(self):
        pilot_rules.save({"pickup": {"name": "Other", "address": "1 Other St", "location": WEST[4]}})
        p = self.plan().json()
        self.assertEqual(p["start"]["name"], "Other")
        west = next(r for r in p["routes"] if r["stops"][0]["location"][0] < -112)
        self.assertEqual(west["stops"][0]["location"], WEST[4])
