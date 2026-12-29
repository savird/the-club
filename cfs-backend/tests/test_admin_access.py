import re
import time
import unittest
from unittest import mock

from fastapi.testclient import TestClient

from app.channels import admin_text, onfleet, sms_bridge
from app.core import admin_auth
from app.main import app
from app.store import accounts, admins, kv, orders
from tests import people

OWNER, STAFF, STRANGER, MEMBER = "+16025550101", "+16025550102", "+16025550199", "+16025550150"
api = TestClient(app)


class Base(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        assert not kv.SHARED and sms_bridge.DRY_RUN and not onfleet.ENABLED
        people.fresh(), people.add("scott")
        self.as_driver = people.driver("d1")
        sms_bridge.state.update(outbox=[], replies=0, active=True)
        sms_bridge.state["threads"].clear()
        self.customer = []  # texts that reached Val as a customer

        async def reply(handle, text):
            self.customer.append((handle, text))

        for p in (mock.patch.object(sms_bridge, "_reply", reply), mock.patch.object(sms_bridge, "TYPING_SECONDS", 0)):
            p.start()
            self.addCleanup(p.stop)

    def sent(self, to):
        return [m["text"] for m in sms_bridge.state["outbox"] if m["to"] == to]

    async def text(self, handle, *texts):
        """What the number gets back. Goes in the same way a real text does."""
        n = len(self.sent(handle))
        if sms_bridge._allowed(handle):
            await sms_bridge._handle(handle, list(texts))
        return self.sent(handle)[n:]

    def sign_in(self, phone):
        request = api.post("/admin/auth/code", json={"phone": phone}).json()["request"]
        code = re.match(r"\d{6}", self.sent(f"+1{admins.phone10(phone)}")[-1])[0]
        return {"x-admin-session": api.post("/admin/auth/verify", json={"phone": phone, "request": request, "code": code}).json()["token"]}

    def staff(self):
        return admins.add(STAFF, "Sam", "staff", by="test")

    def shopper(self, phone):
        """Give this number a customer account too."""
        accounts.create(phone, first="Sam", last="Shopper", email="sam@example.com", plan="Val Monthly", id_checked_at=1.0)

    def order(self, paid=True, **kw):
        return orders.add({"member": "scott", "customer": {"first": "Scott", "last": "Tester"}, "lines": [{"id": next(iter(__import__("app.agent.shop", fromlist=["x"]).BY_ID)), "qty": 1}],
                           "total": 20, "payment": {"status": "authorized" if paid else "awaiting"}, **kw})


class Texts(Base):
    async def test_listed_number_runs_commands(self):
        self.staff()
        o = self.order()
        self.assertIn("Admin mode is on", (await self.text(STAFF, "Admin"))[0])
        self.assertIn(o["id"], (await self.text(STAFF, "orders"))[0])
        self.assertIn("is packed", (await self.text(STAFF, f"packed {o['id'][3:]}"))[0])
        self.assertEqual(orders.get(o["id"])["status"], "packed")
        self.assertEqual(self.customer, [])

    async def test_unlisted_number_is_only_ever_a_customer(self):
        self.staff()
        o = self.order()
        for t in ("admin", "orders", f"cancel {o['id']} yes"):
            self.assertEqual(await self.text(MEMBER, t), [])
        self.assertEqual([t for _, t in self.customer], ["admin", "orders", f"cancel {o['id']} yes"])
        self.assertEqual(orders.get(o["id"])["status"], "confirmed")
        self.assertEqual(await self.text(STRANGER, "admin"), [])
        self.assertEqual(len(self.customer), 3)

    async def test_starts_as_customer_exits_and_times_out(self):
        self.staff()
        self.shopper(STAFF)
        await self.text(STAFF, "orders")
        self.assertEqual(len(self.customer), 1)
        await self.text(STAFF, "admin", "exit", "two gummies please")
        self.assertEqual(self.customer[-1][1], "two gummies please")
        await self.text(STAFF, "admin")
        with mock.patch.object(time, "time", return_value=time.time() + 31 * 60):
            await self.text(STAFF, "orders")
        self.assertEqual(self.customer[-1][1], "orders")

    async def test_removal_ends_admin_mode_at_once_even_if_added_again(self):
        self.staff()
        self.shopper(STAFF)
        await self.text(STAFF, "admin")
        admins.remove(STAFF)
        self.assertEqual(await self.text(STAFF, "orders"), [])
        self.assertEqual(self.customer[-1][1], "orders")
        self.staff()
        self.assertEqual(await self.text(STAFF, "orders"), [])

    async def test_admin_who_is_not_a_member_never_gets_someone_elses_cart(self):
        self.staff()
        self.assertIn("isn't on a member account", (await self.text(STAFF, "add gummies"))[0])
        self.assertEqual(self.customer, [])

    async def test_lookalike_handles_are_not_admins(self):
        for h in ("6025550101@icloud.com", "+446025550101", "+4416025550101", "16025550101x", ""):
            self.assertIsNone(admins.get(h), h)
        for h in ("+16025550101", "6025550101", "(602) 555-0101"):
            self.assertEqual(admins.get(h)["role"], "owner")

    async def test_cancel_asks_first_and_unpaid_orders_do_not_ship(self):
        o = self.order(paid=False)
        await self.text(OWNER, "admin")
        self.assertIn("To confirm", (await self.text(OWNER, f"cancel {o['id']}"))[0])
        self.assertIn("payment", (await self.text(OWNER, f"out {o['id']}"))[0])
        self.assertEqual(orders.get(o["id"])["status"], "confirmed")
        await self.text(OWNER, f"cancel {o['id']} yes")
        self.assertEqual(orders.get(o["id"])["status"], "canceled")
        self.assertIn("already canceled", (await self.text(OWNER, f"packed {o['id']}"))[0])

    async def test_assign(self):
        o = self.order()
        self.assertEqual(await self.text(OWNER, "admin", f"out {o['id']}"), [mock.ANY, "Assign a driver first."])
        name = __import__("app.channels.team", fromlist=["x"]).drivers()[0]["name"]
        await self.text(OWNER, "admin", f"assign {o['id']} {name}")
        self.assertEqual(orders.get(o["id"])["driver"]["name"], name)
        await self.text(OWNER, f"assign {o['id']} none")
        self.assertIsNone(orders.get(o["id"])["driver"])


    async def test_phrases_and_commands_that_work_without_admin_mode(self):
        self.staff()
        self.shopper(STAFF)
        got = []

        async def run(a, args, text):
            got.append((a["name"], args, text))
            return "ok"

        with mock.patch.dict(admin_text.COMMANDS, clear=True):
            admin_text.command("on", action="calls.handle", help="on", match=r"i'?m (working|on)|clocking in", anywhere=True)(run)
            admin_text.command("test", action="carts.change", help="test", match=r"add .+ to \w{4}")(run)
            self.assertEqual(await self.text(STAFF, "I\u2019m working."), ["ok"])
            await self.text(STAFF, "add 2 LA Baker to K7PM")
            await self.text(MEMBER, "I'm working")
            self.assertEqual([t for _, t in self.customer], ["add 2 LA Baker to K7PM", "I'm working"])
            await self.text(STAFF, "admin", "add 2 LA Baker to K7PM")
        self.assertEqual([g[2] for g in got], ["I\u2019m working.", "add 2 LA Baker to K7PM"])


class Roles(Base):
    def test_every_action_has_a_known_role(self):
        for action, roles in admins.ACTIONS.items():
            self.assertTrue(roles and roles <= set(admins.ROLES), action)
        self.assertFalse(admins.can({"role": "owner"}, "not.an.action"))
        self.assertFalse(admins.can({"role": "driver"}, "orders.view"))
        self.assertFalse(admins.can(None, "orders.view"))

    def test_every_team_route_refuses_strangers(self):
        """Walks the app's real routes, so a new /admin route without a check fails here."""
        open_ = {"/admin/auth/code", "/admin/auth/verify", "/admin/auth/logout"}
        seen = 0
        bodies = {"/admin/cart": {"member": "scott", "op": "add", "id": "x"}, "/admin/team": {"phone": STRANGER, "name": "X", "role": "owner"},
                  "/admin/team/{phone}": {"role": "staff"}, "/admin/payments/phone": {"order_id": "x"}, "/admin/payments/{pid}": {"action": "settle"},
                  "/admin/calls/{cid}": {"resolved": True}, "/admin/guests/{code}/cart": {"op": "add", "id": "x"},
                  "/orders/checkout": {"member": "scott"}, "/orders/{oid}/notify": {"status": "packed"}}
        for path, ops in app.openapi()["paths"].items():
            if path in open_ or not (path.startswith("/admin") or path in ("/orders/checkout", "/orders/{oid}/notify")):
                continue
            for method in ops:
                member, driver = people.session("scott"), self.as_driver
                for h in ({}, {"x-admin-session": "made-up"}, {**member, "x-admin-session": member["x-member-session"]}, {**driver, "x-admin-session": driver["x-driver-session"]}):
                    r = api.request(method, re.sub(r"\{\w+\}", "x", path), headers=h, json=bodies.get(path, {}))
                    self.assertEqual(r.status_code, 401, f"{method} {path}: {r.text}")
                    seen += 1
        self.assertGreater(seen, 48)

    def test_staff_work_orders_but_not_the_team_list(self):
        self.staff()
        h, o = self.sign_in(STAFF), self.order()
        self.assertEqual(api.patch(f"/admin/orders/{o['id']}", headers=h, json={"status": "out"}).status_code, 409)  # no driver yet
        self.assertEqual(api.patch(f"/admin/orders/{o['id']}", headers=h, json={"driver": "d1"}).status_code, 200)
        for s in ("packed", "out"):
            self.assertEqual(api.patch(f"/admin/orders/{o['id']}", headers=h, json={"status": s}).status_code, 200)
        self.assertEqual(api.patch(f"/admin/orders/{o['id']}", headers=h, json={"driver": None}).status_code, 409)  # on the road
        self.assertEqual(api.patch(f"/admin/orders/{o['id']}", headers=h, json={"status": "delivered"}).status_code, 200)
        self.assertEqual(api.get("/admin/team", headers=h).status_code, 403)
        self.assertEqual(api.post("/admin/team", headers=h, json={"phone": STRANGER, "name": "X", "role": "owner"}).status_code, 403)
        self.assertEqual(api.delete(f"/admin/team/{OWNER}", headers=h).status_code, 403)
        self.assertNotIn("admins.manage", api.get("/admin/overview", headers=h).json()["me"]["actions"])


class SignIn(Base):
    def test_removal_signs_out_at_once(self):
        boss = self.sign_in(OWNER)
        self.assertEqual(api.post("/admin/team", headers=boss, json={"phone": "602-555-0102", "name": "Sam", "role": "staff"}).status_code, 200)
        h = self.sign_in(STAFF)
        self.assertEqual(api.get("/admin/overview", headers=h).status_code, 200)
        self.assertEqual(api.delete("/admin/team/6025550102", headers=boss).status_code, 200)
        self.assertEqual(api.get("/admin/overview", headers=h).status_code, 401)
        self.staff()
        self.assertEqual(api.get("/admin/overview", headers=h).status_code, 401)

    def test_unlisted_number_gets_no_code_and_the_same_answer(self):
        a, b = (api.post("/admin/auth/code", json={"phone": p}) for p in (STRANGER, OWNER))
        self.assertEqual((a.status_code, a.json().keys(), len(a.json()["request"])), (b.status_code, b.json().keys(), len(b.json()["request"])))
        self.assertEqual(self.sent(STRANGER), [])
        self.assertEqual(api.post("/admin/auth/verify", json={"phone": STRANGER, "request": a.json()["request"], "code": "000000"}).status_code, 401)

    def code(self, visitor=""):
        """Ask for a code as the owner: (request id, the code they were texted)."""
        kv._mem.pop(f"club:codes:wait:admin:6025550101:{visitor or 'unknown'}", None)
        n = len(self.sent(OWNER))
        request = api.post("/admin/auth/code", json={"phone": OWNER}, headers={"x-club-visitor": visitor}).json()["request"]
        texts = self.sent(OWNER)[n:]
        return request, texts[0][:6] if texts else None

    def verify(self, request, code):
        return api.post("/admin/auth/verify", json={"phone": OWNER, "request": request, "code": code}).status_code

    def test_code_works_once_and_allows_five_tries(self):
        request, code = self.code()
        self.assertEqual((self.verify(request, code), self.verify(request, code)), (200, 401))
        request, code = self.code()
        for _ in range(5):
            self.verify(request, "nope")
        self.assertEqual(self.verify(request, code), 401)

    def test_code_and_session_expire(self):
        request, code = self.code()
        with mock.patch.object(time, "time", return_value=time.time() + 601):
            self.assertEqual(self.verify(request, code), 401)
        kv._mem.clear(), kv._mem_exp.clear()
        h = self.sign_in(OWNER)
        with mock.patch.object(time, "time", return_value=time.time() + 12 * 3600 + 1):
            self.assertEqual(api.get("/admin/overview", headers=h).status_code, 401)

    def test_codes_are_rate_limited(self):
        for _ in range(8):
            api.post("/admin/auth/code", json={"phone": OWNER})
        self.assertEqual(len(self.sent(OWNER)), 1)
        for _ in range(8):
            self.code()
        self.assertLessEqual(len(self.sent(OWNER)), 5)

    def test_a_stranger_asking_for_codes_doesnt_lock_the_owner_out(self):
        mine, code = self.code("1.1.1.1")
        for _ in range(8):
            theirs, _c = self.code("6.6.6.6")
            self.verify(theirs, "000000")
        self.assertEqual(self.verify(mine, code), 200)  # their requests didn't replace this code or use up its tries
        self.assertTrue(self.code("1.1.1.1")[1])  # and there's still room for the owner to ask again

    def test_the_answer_takes_as_long_for_a_stranger(self):
        async def slow(*_a):
            time.sleep(0.05)
            return "x" * 20

        took = []
        with mock.patch.object(admin_auth, "ANSWER_S", 0.2), mock.patch.object(admin_auth.codes, "send", slow):
            for p in (OWNER, STRANGER):
                t = time.monotonic()
                api.post("/admin/auth/code", json={"phone": p})
                took.append(time.monotonic() - t)
        self.assertTrue(all(0.2 <= t < 0.3 for t in took), took)

    def test_sign_out(self):
        h = self.sign_in(OWNER)
        api.post("/admin/auth/logout", headers=h)
        self.assertEqual(api.get("/admin/overview", headers=h).status_code, 401)

    def test_store_down_is_not_access_and_not_a_silent_removal(self):
        self.staff()
        h = self.sign_in(OWNER)
        with mock.patch.object(kv, "fetch", side_effect=kv.Unavailable("down")):
            self.assertEqual(api.get("/admin/overview", headers=h).status_code, 503)
        with mock.patch.object(kv, "save", side_effect=kv.Unavailable("down")):
            self.assertEqual(api.delete("/admin/team/6025550102", headers=h).status_code, 503)
        self.assertIsNotNone(admins.get(STAFF))

    def test_last_owner_stays(self):
        with mock.patch.dict("os.environ", {"VAL_OWNER_PHONES": ""}):
            admins.add(STAFF, "Sam", "owner", by="test")
            with self.assertRaises(ValueError):
                admins.remove(STAFF)
            with self.assertRaises(ValueError):
                admins.set_role(STAFF, "staff")
            self.assertEqual(admins.get(STAFF)["role"], "owner")

    def test_find_cart(self):
        h, o = self.sign_in(OWNER), self.order()
        for q in ("scott", "scott@example.com", "602 555 0150", o["id"], o["id"][3:]):
            self.assertEqual([c["id"] for c in api.get("/admin/carts/find", headers=h, params={"q": q}).json()["carts"]], ["scott"], q)
        self.assertEqual(api.get("/admin/carts/find", headers=h, params={"q": "zzz"}).json()["carts"], [])


if __name__ == "__main__":
    unittest.main()
