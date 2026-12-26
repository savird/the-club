import datetime as dt
import json
import time
from concurrent.futures import ThreadPoolExecutor
from unittest import mock

from app.agent import shop
from app.channels import sms_bridge
from app.store import cart_store, kv, orders, pilot
from tests import people
from tests.test_admin_access import MEMBER, OWNER, STAFF, Base, api

PID = next(p["id"] for p in shop.CATALOG if p["category"] not in ("Vapes", "Concentrates"))
REPLY = sms_bridge._reply  # the real one; Base swaps it out


def at(day, hour, minute=0):
    """Pretend it's this time in Phoenix (June 7, 2027 is a Monday)."""
    t = dt.datetime(2027, 6, 7 + day, hour, minute, tzinfo=pilot.PHOENIX).timestamp()
    return mock.patch.object(time, "time", return_value=t)


def web(**kw):
    return api.post("/orders", headers=SCOTT, json={"lines": [{"id": PID, "qty": 1}], "promo": "PILOT", "slot": "7:00–8:00 PM", "address_line": people.HOME["scott"], **kw})


SCOTT: dict = {}


class Limits(Base):
    def setUp(self):
        super().setUp()
        SCOTT.update(people.session("scott"))
        # the days these tests pretend it is are past the sign-in's end
        p = mock.patch.dict(kv._mem_exp, clear=True)
        p.start()
        self.addCleanup(p.stop)

    def test_nothing_set_blocks_nothing(self):
        self.assertEqual(pilot.settings(), pilot.UNSET)
        for h in (0, 12, 23):
            with at(6, h):
                self.assertEqual(web().status_code, 200)

    def test_hours_and_days(self):
        pilot.save("10:00", "20:30", [0, 1], None)
        for day, h, m, code in ((0, 9, 59, 409), (0, 10, 0, 200), (1, 20, 29, 200), (1, 20, 30, 409), (2, 12, 0, 409)):
            with at(day, h, m):
                self.assertEqual(web().status_code, code, (day, h, m))
        self.assertEqual(len(orders.all_orders()), 2)
        with at(0, 9):
            self.assertIn("10 AM to 8:30 PM", web().json()["message"])

    def test_cap_counts_every_channel_resets_daily_and_skips_canceled(self):
        pilot.save(None, None, None, 2)
        with at(0, 23, 59):
            first = web().json()["id"]
            cart_store.apply("scott", "add", PID, 1, source="web")
            h = self.sign_in(OWNER)
            self.assertEqual(api.post("/orders/checkout", headers=h, json={"member": "scott", "notify": False, "promo": "PILOT"}).status_code, 200)
            self.assertEqual(web().status_code, 409)
            cart_store.apply("scott", "add", PID, 1, source="web")
            self.assertEqual(api.post("/orders/checkout", headers=h, json={"member": "scott", "notify": False, "promo": "PILOT"}).status_code, 400)
            self.assertTrue(cart_store.lines("scott"))
            orders.update(first, status="canceled")
            self.assertEqual(web().status_code, 200)
            self.assertEqual(web().status_code, 409)
        with at(1, 0, 0):
            self.assertEqual(web().status_code, 200)

    def test_orders_arriving_together_cannot_pass_the_cap(self):
        pilot.save(None, None, None, 3)
        with ThreadPoolExecutor(12) as pool:
            codes = [r.status_code for r in pool.map(lambda _: web(), range(12))]
        self.assertEqual((codes.count(200), len(orders.all_orders())), (3, 3))

    async def test_by_text(self):
        async def turn(req, _conn):
            yield json.dumps({"t": "text", "d": "Placing it."})
            yield json.dumps({"t": "checkout", "pay": True, "day": "Today", "promo": "pilot"})
            yield json.dumps({"t": "done", "messages": []})

        with at(0, 9):  # carts expire, so fill it on the pretend day
            cart_store.apply("scott", "add", PID, 1, source="web")
            pilot.save("10:00", "20:00", None, None)
        with mock.patch.object(sms_bridge, "_turn", turn), mock.patch.object(sms_bridge, "SOURCE", "sms"), \
                mock.patch.object(sms_bridge.asyncio, "sleep", mock.AsyncMock()):
            with at(0, 21):
                await REPLY(MEMBER, "place it")
                self.assertIn("I couldn't place the order. Val takes orders from 10 AM to 8 PM", self.sent(MEMBER)[-1])
                self.assertEqual(orders.all_orders(), [])
                self.assertTrue(cart_store.lines("scott"))
            with at(0, 12):
                await REPLY(MEMBER, "place it")
                self.assertEqual([o["source"] for o in orders.all_orders()], ["sms"])
                self.assertEqual(cart_store.lines("scott"), [])

    def test_a_refused_order_is_not_counted_and_can_be_sent_again(self):
        pilot.save("10:00", "20:00", None, 1)
        with at(0, 9):
            for _ in range(3):
                r = web(key="again")
                self.assertEqual((r.status_code, r.json()["message"]), (409, "Val takes orders from 10 AM to 8 PM, Phoenix time."))
        self.assertEqual(orders.all_orders(), [])
        with at(0, 11):
            self.assertEqual(web(key="again").status_code, 200)
            self.assertEqual(web(key="again").json()["id"], orders.all_orders()[0]["id"])  # sent twice: the same order
            self.assertEqual(web(key="another").status_code, 409)
        self.assertEqual(len(orders.all_orders()), 1)

    def test_existing_orders_carry_on_when_closed(self):
        with at(0, 12):
            oid = web().json()["id"]
            pilot.save("10:00", "13:00", None, None)
        with at(0, 22):
            self.assertEqual(web().status_code, 409)
            self.assertEqual(api.get(f"/orders/{oid}", headers=SCOTT).status_code, 200)
            self.assertEqual(api.post("/ezepay/sessions", headers=SCOTT, json={"order_id": oid}).status_code, 200)

    def test_store_down_blocks_instead_of_guessing(self):
        real = kv.fetch

        def down(key, default=None):
            if key == pilot.KEY:
                raise kv.Unavailable("down")
            return real(key, default)

        with mock.patch.object(kv, "fetch", down):
            self.assertEqual(web().status_code, 409)
        with mock.patch.object(orders, "all_orders", side_effect=kv.Unavailable("down")):
            pilot.save(None, None, None, 5)
            self.assertEqual(web().status_code, 409)  # can't count today's orders: no order, rather than one too many
        with mock.patch.object(kv, "fetch", side_effect=kv.Unavailable("down")):
            self.assertEqual(web().status_code, 503)

    def test_only_owners_set_them_and_bad_values_are_refused(self):
        self.staff()
        self.assertEqual(api.put("/admin/pilot", headers=self.sign_in(STAFF), json={"daily_cap": 5}).status_code, 403)
        h = self.sign_in(OWNER)
        for bad in ({"open": "10:00"}, {"open": "20:00", "close": "10:00"}, {"open": "9am", "close": "5pm"}, {"days": []}, {"days": [7]}, {"daily_cap": 0}):
            self.assertEqual(api.put("/admin/pilot", headers=h, json=bad).status_code, 400, bad)
        self.assertEqual(pilot.settings(), pilot.UNSET)
        self.assertEqual(api.put("/admin/pilot", headers=h, json={"open": "10:00", "close": "20:00", "daily_cap": 5}).status_code, 200)
        self.assertEqual(api.put("/admin/pilot", headers=h, json={}).json()["settings"], pilot.UNSET)
