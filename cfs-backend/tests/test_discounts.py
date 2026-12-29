"""An owner sets the discounts and promo codes; the site, checkout and Val all use them from then on."""
import json
import unittest
from unittest import mock

from fastapi.testclient import TestClient

from app.agent import prompt, shop
from app.channels import ordering
from app.core import admin_auth
from app.main import app
from app.store import admins, discounts, kv, orders
from tests import people

STAFF = "+16025550106"
A, B = "edb-003", "flw-001"
FILE = {"member": 30, "box": 10, "subscribe": 5, "codes": [{"code": "PILOT", "pct": 100, "active": True}]}


class Discounts(unittest.TestCase):
    def setUp(self):
        people.fresh(), people.add("scott")
        discounts.refresh()
        self.addCleanup(lambda: (people.fresh(), discounts.refresh()))
        self.http = TestClient(app)
        self.owner, self.staff = self.sign_in("6025550101"), None
        admins.add(STAFF, "Test", "staff", "test")
        self.staff = self.sign_in(STAFF[2:])

    def sign_in(self, phone):
        a = admins.get(phone)
        kv.put(admin_auth.SESSION + admin_auth._hash(phone), {"phone": phone, "id": a["id"]})
        return {"x-admin-session": phone}

    def put(self, headers=None, **change):
        return self.http.put("/admin/discounts", headers=headers or self.owner, json={**FILE, **change})

    def order(self, code, **more):
        return self.http.post("/orders", headers=people.session("scott"), json={
            "slot": ordering.SLOTS["Today"][0], "address_line": people.HOME["scott"], "lines": [{"id": A, "qty": 1}], "promo": code, **more})

    def test_to_begin_with(self):
        d = self.http.get("/admin/discounts", headers=self.owner).json()
        self.assertEqual((d["discounts"], d["box_size"], d["nobody_can_order"]), (FILE, 3, False))
        self.assertEqual(shop.order_totals([{"id": A, "qty": 3}])["box"], round(shop.BY_ID[A]["member_price"] * 3 * .1, 2))

    def test_reaches_everything(self):
        was = {p["id"]: p["member_price"] for p in shop.CATALOG}
        self.assertEqual(self.put(member=40, box=20, subscribe=15).status_code, 200)
        retail = shop.BY_ID[A]["retail_price"]
        t = shop.order_totals([{"id": A, "qty": 3}], subscribed=True)
        self.assertEqual((t["member"], t["box"]), (round(retail * .6 * 3, 2), round(retail * .6 * 3 * .2, 2)))
        self.assertAlmostEqual(t["subscribe"], retail * .6 * 3 * .8 * .15, delta=.01)
        d = self.http.get("/data").json()
        self.assertEqual(next(p["member_price"] for p in d["catalog"] if p["id"] == A), round(retail * .6, 2))
        self.assertEqual((d["settings"]["box"]["pct"], d["settings"]["subscribe"]["pct"]), (20, 15))
        self.assertNotIn("PILOT", str(d))
        self.assertIn("take an extra 20% off", prompt.system_prompt())
        self.assertIn("at 15% off", prompt.system_prompt())
        self.put()
        self.assertEqual({p["id"]: p["member_price"] for p in shop.CATALOG}, was)  # back to the menu's own prices, to the cent

    def test_another_server_picks_it_up(self):
        kv.save(discounts.KEY, {**FILE, "box": 35})  # saved somewhere else
        discounts._read_at = 0
        self.assertEqual(self.http.get("/data").json()["settings"]["box"]["pct"], 35)

    def test_box_off(self):
        self.put(box=0)
        self.assertEqual(shop.order_totals([{"id": A, "qty": 4}])["box"], 0)
        self.assertNotIn("The Box", prompt.system_prompt())
        self.assertIsNone(shop.cart_view([{"id": A, "qty": 4}])["box"])

    def test_codes(self):
        self.put(codes=[{"code": "pilot", "pct": 100, "active": False}, {"code": " friends ", "pct": 100, "active": True}, {"code": "TEN", "pct": 10, "active": True}])
        check = lambda c: self.http.post("/promo", json={"code": c})
        self.assertEqual(check("PILOT").status_code, 404)
        self.assertEqual(check("friends").json(), {"code": "FRIENDS", "pct": 100, "free": True})
        self.assertEqual(check("TEN").json(), {"code": "TEN", "pct": 10, "free": False})
        self.assertEqual(self.order("PILOT").json()["message"], "That promo code isn't valid.")
        r = self.order("TEN")  # no bank to take the rest
        self.assertEqual((r.status_code, "takes 10% off" in r.json()["message"]), (409, True))
        r = self.order("FRIENDS").json()
        self.assertEqual((r["total"], orders.get(r["id"])["promo"]), (0, "FRIENDS"))
        self.put(codes=[])
        self.assertEqual(self.order("FRIENDS").status_code, 409)

    def test_part_off_with_a_bank(self):
        self.put(codes=[{"code": "HALF", "pct": 50, "active": True}])
        t = shop.order_totals([{"id": A, "qty": 1}], code="HALF", tip=3)
        due = round(t["items"] - t["promo_off"], 2)
        self.assertEqual(t["promo_off"], round(t["items"] / 2, 2))
        self.assertAlmostEqual(t["service_fee"], due * .05, delta=.006)
        self.assertAlmostEqual(t["tax"], due * .251, delta=.006)
        self.assertAlmostEqual(t["total"], due + t["service_fee"] + t["tax"] + 3, places=2)
        self.assertEqual((t["promo"], t["code"]), (None, "HALF"))  # `promo` marks a free order
        with mock.patch.dict(shop.SETTINGS["payments"], bank_connected=True):
            self.assertIsNone(ordering.refusal([{"id": A, "qty": 1}], "HALF"))

    def test_val_can_switch_on_subscribe_and_save(self):
        from app.agent.tools import run_tool
        cart, events = [], []
        r = json.loads(run_tool("add_to_cart", {"items": [{"id": A, "qty": 1}]}, cart, events.append, member=True).content)
        saves = shop.order_totals([{"id": A, "qty": 1}], subscribed=True)["subscribe"]
        self.assertEqual(r["subscribe_and_save"]["saves_today"], saves)  # so she can offer it
        r = json.loads(run_tool("subscribe_and_save", {"on": True}, cart, events.append, member=True).content)
        self.assertEqual((r["every_weeks"], r["saves_today"], events[-1]), (4, saves, {"t": "subscribe", "weeks": 4}))
        run_tool("subscribe_and_save", {"on": False}, cart, events.append, member=True)
        self.assertEqual(events[-1], {"t": "subscribe", "weeks": None})
        n = len(events)
        for args, kw in (({"on": True, "weeks": 3}, {}), ({"on": True}, {"phone": True})):
            self.assertTrue(run_tool("subscribe_and_save", args, cart, events.append, member=True, **kw).is_error)
        self.assertTrue(run_tool("subscribe_and_save", {"on": True}, [], events.append).is_error)
        self.assertEqual(len(events), n)
        self.assertNotIn("subscribe_and_save", run_tool("add_to_cart", {"items": [{"id": A, "qty": 1}]}, [], events.append, member=True, phone=True).content)

    def test_a_price_they_havent_seen_isnt_charged(self):
        with mock.patch.dict(shop.SETTINGS["payments"], bank_connected=True):
            total = shop.order_totals([{"id": A, "qty": 1}])["total"]
            kv.save(discounts.KEY, {**FILE, "member": 20})  # changed while their page was open
            r = self.order("", shown=total)
            self.assertEqual(r.status_code, 409)
            self.assertIn("prices changed", r.json()["message"])
            self.assertEqual(self.order("", shown=shop.order_totals([{"id": A, "qty": 1}])["total"]).status_code, 200)

    def test_only_owners_and_only_sensible_numbers(self):
        self.assertEqual(self.put(self.staff).status_code, 403)
        self.assertEqual(self.http.get("/admin/discounts", headers=self.staff).status_code, 403)
        code = lambda **c: {"codes": [{"code": "ABC", "pct": 10, "active": True, **c}]}
        for bad in ({"member": 0}, {"member": 91}, {"box": -1}, {"box": 95}, {"subscribe": 0}, code(pct=0), code(pct=101), code(code="A B"), code(code="AB"),
                    {"codes": code()["codes"] * 2}):
            self.assertEqual(self.put(**bad).status_code, 400, bad)
        self.assertEqual(self.put(box=12.5).status_code, 422)
        self.assertIsNone(kv.fetch(discounts.KEY))
        self.assertTrue(self.put(codes=[]).json()["nobody_can_order"])

    def test_store_down(self):
        with mock.patch.object(kv, "fetch", side_effect=kv.Unavailable("down")):
            discounts._read_at = 0
            self.assertEqual(self.http.get("/data").status_code, 200)  # carries on with the last ones


if __name__ == "__main__":
    unittest.main()
