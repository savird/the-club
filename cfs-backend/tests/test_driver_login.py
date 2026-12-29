"""Drivers' accounts: signing in, keeping to their own deliveries, and what staff can do to them."""
import re
from unittest import mock

from app.channels import team
from app.core import passwords
from app.store import admins, drivers, kv, orders
from main import app
from tests import people
from tests.test_admin_access import OWNER, STAFF, Base, api

NEW = {"name": "Rosa Lindqvist", "username": "Rosa.L", "password": "copper-kettle-47", "phone": "602-555-0165", "vehicle": "Blue Honda Fit", "plate": "abc123"}


class Drivers(Base):
    def setUp(self):
        super().setUp()
        self.staff()
        self.h = self.sign_in(STAFF)

    def add(self, **kw):
        return api.post("/admin/drivers", headers=self.h, json={**NEW, **kw})

    def login(self, username="rosa.l", password=NEW["password"], place=""):
        return api.post("/driver/login", json={"username": username, "password": password}, headers={"x-club-visitor": place})

    def signed_in(self, **kw):
        return {"x-driver-session": self.login(**kw).json()["token"]}

    def board(self, did, h):
        return api.get(f"/driver/{did}/board", headers=h).status_code

    def assign(self, oid, did):
        return api.patch(f"/admin/orders/{oid}", headers=self.h, json={"driver": did})


class Login(Drivers):
    def test_a_new_driver_signs_in_and_can_be_assigned(self):
        d = self.add().json()["driver"]
        self.assertIn(d["id"], [x["id"] for x in api.get("/admin/overview", headers=self.h).json()["drivers"]])
        o = self.order()
        self.assertEqual(self.assign(o["id"], d["id"]).status_code, 200)
        h = self.signed_in()
        self.assertEqual([x["id"] for x in api.get("/driver/roster", headers=h).json()["drivers"]], [d["id"]])
        self.assertEqual([x["id"] for x in api.get(f"/driver/{d['id']}/board", headers=h).json()["active"]], [o["id"]])
        api.post("/driver/login/out", headers=h)
        self.assertEqual(self.board(d["id"], h), 401)

    def test_only_their_own(self):
        did, o = self.add().json()["driver"]["id"], self.order()
        self.assign(o["id"], "d1")
        h = self.signed_in()
        for method, path in (("GET", "board"), ("POST", "location"), ("POST", "offline"), ("POST", f"orders/{o['id']}"), ("GET", f"orders/{o['id']}/messages"), ("POST", f"orders/{o['id']}/messages")):
            body = {"lat": 1, "lng": 1, "action": "at_store", "text": "hi"}
            self.assertEqual(api.request(method, f"/driver/d1/{path}", headers=h, json=body).status_code, 403, path)
            self.assertEqual(api.request(method, f"/driver/d1/{path}", json=body).status_code, 401, path)
        # another driver's order under their own name
        self.assertEqual(api.post(f"/driver/{did}/orders/{o['id']}", headers=h, json={"action": "at_store"}).status_code, 409)
        self.assertEqual(api.get(f"/driver/{did}/orders/{o['id']}/messages", headers=h).status_code, 409)
        self.assertNotIn(o["id"], api.get(f"/driver/{did}/board", headers=h).text)

    def test_an_offer_doesnt_say_who_or_exactly_where(self):
        did = self.add().json()["driver"]["id"]
        self.order(address_line=people.HOME["scott"], address_at=people.AT["scott"])
        r = api.get(f"/driver/{did}/board", headers=self.signed_in())
        self.assertEqual(len(r.json()["offers"]), 1)
        for private in ("Tester", "Ocotillo", str(people.AT["scott"][0])):
            self.assertNotIn(private, r.text)

    def test_guessing_runs_out(self):
        self.add()
        for _ in range(passwords.PER_NAME_HERE):
            self.assertEqual(self.login(password="wrong", place="9.9.9.9").status_code, 401)
        self.assertEqual(self.login(place="9.9.9.9").status_code, 429)
        self.assertEqual(self.login(place="8.8.8.8").status_code, 200)

    def test_a_customers_password_opens_nothing_here(self):
        self.assertEqual(self.login("scott", "whatever-1").status_code, 401)
        s = people.session("scott")["x-member-session"]
        self.assertEqual(self.board("d1", {"x-driver-session": s}), 401)
        self.assertEqual(api.get("/account/me", headers={"x-member-session": self.as_driver["x-driver-session"]}).status_code, 401)

    def test_the_texted_code_is_gone(self):
        self.assertIn(api.post("/driver/login/code", json={"phone": "6025550160"}).status_code, (404, 405))


class Managing(Drivers):
    def test_disabling_ends_access_at_once(self):
        did = self.add().json()["driver"]["id"]
        waiting, out = self.order(), self.order()
        for o in (waiting, out):
            self.assign(o["id"], did)
        for s in ("packed", "out"):
            api.patch(f"/admin/orders/{out['id']}", headers=self.h, json={"status": s}).raise_for_status()
        h = self.signed_in()
        self.assertEqual(self.board(did, h), 200)
        r = api.post(f"/admin/drivers/{did}/active", headers=self.h, json={"active": False}).json()["driver"]
        self.assertEqual((r["active"], r["released"], r["still_out"]), (False, [waiting["id"]], [out["id"]]))
        self.assertEqual((self.board(did, h), self.login().status_code), (401, 401))
        self.assertIsNone(orders.get(waiting["id"])["driver"])
        self.assertEqual(orders.get(out["id"])["driver"]["name"], NEW["name"])
        self.assertEqual(self.assign(waiting["id"], did).status_code, 400)  # not assignable
        self.assertEqual(self.assign(out["id"], "d1").status_code, 200)
        api.post(f"/admin/drivers/{did}/active", headers=self.h, json={"active": True}).raise_for_status()
        self.assertEqual(self.board(did, h), 401)  # the old sign-in stays ended
        self.assertEqual(self.login().status_code, 200)

    def test_a_new_password_signs_them_out_and_is_never_shown(self):
        did = self.add().json()["driver"]["id"]
        h = self.signed_in()
        self.assertEqual(api.post(f"/admin/drivers/{did}/password", headers=self.h, json={"password": "weak"}).json()["field"], "password")
        self.assertEqual(self.board(did, h), 200)
        r = api.post(f"/admin/drivers/{did}/password", headers=self.h, json={"password": "amber-harbor-19"})
        self.assertEqual((r.status_code, self.board(did, h)), (200, 401))
        self.assertEqual((self.login().status_code, self.login(password="amber-harbor-19").status_code), (401, 200))
        for text in (r.text, api.get("/admin/drivers", headers=self.h).text, api.get("/admin/overview", headers=self.h).text):
            for secret in ("amber-harbor-19", "scrypt", "hash"):
                self.assertNotIn(secret, text)
        self.assertNotIn("amber-harbor-19", str(kv._mem))

    def test_deleting(self):
        did, o, past = self.add().json()["driver"]["id"], self.order(), self.order()
        orders.update(past["id"], status="delivered", driver=drivers.public(drivers.find(did)), set_driver=True)
        self.assign(o["id"], did)
        for s in ("packed", "out"):
            api.patch(f"/admin/orders/{o['id']}", headers=self.h, json={"status": s}).raise_for_status()
        h = self.signed_in()
        self.assertEqual(api.delete(f"/admin/drivers/{did}", headers=self.h).status_code, 409)  # they have a bag
        self.assign(o["id"], "d1")
        self.assertEqual(api.delete(f"/admin/drivers/{did}", headers=self.h).status_code, 200)
        self.assertEqual((self.board(did, h), self.login().status_code), (401, 401))
        self.assertEqual(orders.get(past["id"])["driver"]["name"], NEW["name"])
        self.assertEqual(api.delete(f"/admin/drivers/{did}", headers=self.h).status_code, 404)

    def test_editing(self):
        did, o = self.add().json()["driver"]["id"], self.order()
        self.assign(o["id"], did)
        orders.mark(o["id"], "at_store")
        r = api.patch(f"/admin/drivers/{did}", headers=self.h, json={"vehicle": "Red Kia Soul", "username": "rosa"})
        self.assertEqual((r.status_code, r.json()["driver"]["name"]), (200, NEW["name"]))
        now = orders.get(o["id"])
        self.assertEqual((now["driver"]["vehicle"], bool(now["steps"].get("at_store"))), ("Red Kia Soul", True))
        self.assertEqual((self.login().status_code, self.login("rosa").status_code), (401, 200))

    def test_problems_name_the_field(self):
        self.add()
        for kw, status, field in (({"username": "ROSA.l"}, 409, "username"), ({"username": "a b"}, 400, "username"), ({"username": "x.y", "password": "password1"}, 400, "password"),
                                  ({"username": "x.y", "name": " "}, 400, "name"), ({"username": "x.y", "phone": "12"}, 400, "phone")):
            r = self.add(**kw)
            self.assertEqual((r.status_code, r.json()["field"]), (status, field), kw)
        self.assertEqual(len(drivers.everyone()), 2)

    async def test_the_shared_functions_check_the_role(self):
        for who in (None, {"phone": "6025550199", "name": "X", "role": "customer"}):
            with self.assertRaises(admins.Refused):
                await team.create_driver(who, name="A", username="abc", password=NEW["password"])
            with self.assertRaises(admins.Refused):
                await team.delete_driver(who, "d1")
            with self.assertRaises(admins.Refused):
                team.list_drivers(who)
        self.assertEqual([d["id"] for d in drivers.everyone()], ["d1"])

    def test_a_store_error_never_reads_as_no_drivers(self):
        with mock.patch.object(kv, "fetch", side_effect=kv.Unavailable("down")):
            self.assertEqual(self.board("d1", self.as_driver), 503)


class OldOrders(Drivers):
    """Orders from when there were six made-up drivers, whose ids nobody has now."""
    OLD = {"id": "d6", "name": "Lena Fujita", "vehicle": "Blue Toyota Prius LE", "plate": "WEJ8142"}

    def test_they_still_show_and_unfinished_ones_can_be_given_to_someone(self):
        done, stuck, out = self.order(), self.order(), self.order()
        orders.update(done["id"], status="delivered", driver=self.OLD, set_driver=True)
        orders.update(stuck["id"], status="packed", driver=self.OLD, set_driver=True)
        orders.update(out["id"], status="out", driver=self.OLD, set_driver=True)
        api.get("/admin/overview", headers=self.h).raise_for_status()
        for o in (done, stuck, out):
            r = api.get(f"/orders/{o['id']}", headers=people.session("scott"))
            self.assertEqual((r.status_code, r.json()["driver"]["name"]), (200, "Lena Fujita"))
        r = api.patch(f"/admin/orders/{stuck['id']}", headers=self.h, json={"status": "out"})
        self.assertEqual((r.status_code, "Assign someone else" in r.json()["message"]), (409, True))
        for o in (stuck, out):
            self.assertEqual(self.assign(o["id"], "d1").status_code, 200)
        self.assertEqual(api.post(f"/orders/{done['id']}/rating", headers=people.session("scott"), json={"stars": 5}).status_code, 200)



class NotStaff(Drivers):
    """Customers and drivers can't reach anything the dashboard uses, with their own sign-in in any header."""

    def test_every_admin_route_refuses_them(self):
        open_ = {"/admin/auth/code", "/admin/auth/verify", "/admin/auth/logout"}
        bodies = {"/admin/cart": {"member": "scott", "op": "add", "id": "x"}, "/admin/team": {"phone": "6025550199", "name": "X", "role": "owner"},
                  "/admin/team/{phone}": {"role": "staff"}, "/admin/payments/phone": {"order_id": "x"}, "/admin/payments/{pid}": {"action": "settle"},
                  "/admin/calls/{cid}": {"resolved": True}, "/admin/guests/{code}/cart": {"op": "add", "id": "x"}, "/admin/drivers": NEW,
                  "/admin/drivers/{did}/password": {"password": "amber-harbor-19"}, "/admin/drivers/{did}/active": {"active": False}}
        member, driver = people.session("scott"), self.as_driver
        seen = 0
        for path, ops in app.openapi()["paths"].items():
            if not path.startswith("/admin") or path in open_:
                continue
            for method in ops:
                for token in (member["x-member-session"], driver["x-driver-session"]):
                    h = {**member, **driver, "x-admin-session": token}
                    r = api.request(method, re.sub(r"\{\w+\}", "d1", path), headers=h, json=bodies.get(path, {}))
                    self.assertEqual(r.status_code, 401, f"{method} {path}: {r.text}")
                    seen += 1
        self.assertGreater(seen, 40)
        self.assertEqual([d["id"] for d in drivers.active()], ["d1"])
