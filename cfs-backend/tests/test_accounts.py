"""Customers' sign-in, joining, and what one customer can and can't see or do."""
import re
import time
from unittest import mock

from app.channels import sms_bridge
from app.store import accounts, kv, orders
from tests import people
from tests.test_admin_access import OWNER, Base, api

NEW = "+16025550177"
PID = "flw-001"
SLOT = "7:00–8:00 PM"


class Joining(Base):
    def code(self, phone):
        n = len(self.sent(phone))
        r = api.post("/account/code", json={"phone": phone})
        return r.json().get("request"), re.match(r"\d{6}", self.sent(phone)[n:][0])[0]

    def ticket(self, phone=NEW):
        request, code = self.code(phone)
        return api.post("/account/verify", json={"phone": phone, "request": request, "code": code}).json()["ticket"]

    def test_joining_makes_an_account_and_signs_in(self):
        t = self.ticket()
        join = {"ticket": t, "email": "new@example.com", "plan": "Monthly"}
        self.assertEqual(api.post("/account/join", json=join).status_code, 409)  # no ID check yet
        ok = api.post("/account/id", json={"ticket": t, "name": "New Person", "dob": "1990-01-02", "sample": True}).json()
        self.assertTrue(ok["ok"], ok)
        r = api.post("/account/join", json=join).json()
        self.assertEqual((r["account"]["first"], r["account"]["phone"]), ("New", "(602) 555-0177"))
        h = {"x-member-session": r["token"]}
        self.assertEqual(api.get("/account/me", headers=h).json()["id"], r["account"]["id"])
        self.assertEqual(api.post("/account/join", json=join).status_code, 401)  # the ticket is used up
        api.post("/account/logout", headers=h)
        self.assertEqual(api.get("/account/me", headers=h).status_code, 401)

    def test_under_21_cant_join(self):
        t = self.ticket()
        r = api.post("/account/id", json={"ticket": t, "name": "Too Young", "dob": f"{time.gmtime().tm_year - 19}-01-02", "sample": True}).json()
        self.assertFalse(r["ok"])
        self.assertEqual(api.post("/account/join", json={"ticket": t, "email": "y@example.com", "plan": "Monthly"}).status_code, 409)

    def test_a_returning_member_signs_in(self):
        request, code = self.code(people.PHONES["scott"])
        body = {"phone": people.PHONES["scott"], "request": request}
        self.assertEqual(api.post("/account/verify", json={**body, "code": "nope"}).status_code, 401)
        self.assertEqual(api.post("/account/verify", json={**body, "code": code}).json()["account"]["id"], "scott")

    def test_one_place_cant_text_lots_of_numbers(self):
        for n in range(20):
            api.post("/account/code", json={"phone": f"+1602555{n:04d}"}, headers={"x-club-visitor": "9.9.9.9"})
        self.assertLessEqual(len(sms_bridge.state["outbox"]), 12)

    def test_a_sample_card_is_refused_on_a_live_site(self):
        from app.api import account
        t = self.ticket()
        with mock.patch.object(account, "SAMPLE_ID", False):
            r = api.post("/account/id", json={"ticket": t, "name": "New Person", "dob": "1990-01-02", "sample": True})
        self.assertEqual(r.status_code, 400)

    def test_on_a_live_site_only_an_owner_can_use_a_sample_card(self):
        from app.api import account
        from app.store import admins
        staff = "+16025550178"
        admins.add(staff, "Sam", admins.STAFF, "test")
        card = {"ok": True, "problems": [], "fields": {"marked_sample": True}}
        body = {"name": "New Person", "dob": "1990-01-02"}
        with mock.patch.object(account, "SAMPLE_ID", False), mock.patch.object(account.id_api, "verify_document", side_effect=lambda _: {**card, "problems": []}):
            for phone, may in ((NEW, False), (staff, False), (OWNER, True)):
                t = self.ticket(phone)
                photo = api.post("/account/id", json={"ticket": t, **body, "image": "x" * 40}).json()
                self.assertEqual(photo["ok"], may, phone)
                self.assertEqual(api.post("/account/id", json={"ticket": t, **body, "sample": True}).status_code, 200 if may else 400, phone)
            young = api.post("/account/id", json={"ticket": t, "name": "New Person", "dob": f"{time.gmtime().tm_year - 19}-01-02", "sample": True}).json()
            self.assertFalse(young["ok"])  # the age rule still applies


class Private(Base):
    def setUp(self):
        super().setUp()
        people.add("idris")
        self.scott, self.idris = people.session("scott"), people.session("idris")

    def buy(self, h, **kw):
        return api.post("/orders", headers=h, json={"lines": [{"id": PID, "qty": 1}], "promo": "PILOT", "slot": SLOT, "address_line": people.HOME["scott"], **kw})

    def test_the_website_data_has_no_customers_or_codes(self):
        r = api.get("/data")
        text = r.text
        self.assertEqual({"member", "members", "promos"} & set(r.json()), set())
        for secret in ("password", "PILOT", "@gmail", "@example"):
            self.assertNotIn(secret, text)

    def test_ordering_needs_a_sign_in_and_ignores_who_the_page_names(self):
        self.assertEqual(self.buy({}).status_code, 401)
        oid = self.buy(self.idris, member="scott", id="VL-11111", total=0.01).json()["id"]
        self.assertNotEqual(oid, "VL-11111")
        self.assertEqual(orders.get(oid)["member"], "idris")

    def test_an_order_is_only_shown_to_its_customer_its_link_and_the_team(self):
        oid = self.buy(self.scott).json()["id"]
        url, key = f"/orders/{oid}", orders.get(oid)["key"]
        for h, q, want in (({}, "", 404), (self.idris, "", 404), ({}, "?k=wrong", 404), (self.scott, "", 200), ({}, f"?k={key}", 200), (self.sign_in(OWNER), "", 200)):
            self.assertEqual(api.get(url + q, headers=h).status_code, want, (h.keys(), q))
        self.assertNotIn(key, api.get(url, headers=self.scott).text)

    def test_the_texted_link_leaves_out_the_trip_report(self):
        oid = self.buy(self.scott).json()["id"]
        orders.set_trip(oid, {"version": 2, "number": "TP-1", "filed_at": 1.0, "consumer": {"dob": "1980-05-05"}})
        shared = api.get(f"/orders/{oid}?k={orders.get(oid)['key']}")
        self.assertNotIn("1980-05-05", shared.text)
        self.assertEqual(shared.json()["trip_filed"]["number"], "TP-1")
        self.assertIn("1980-05-05", api.get(f"/orders/{oid}", headers=self.scott).text)

    def test_products_over_50_dollars_are_refused(self):
        r = self.buy(self.scott, lines=[{"id": PID, "qty": 9}])
        self.assertEqual(r.status_code, 409)
        self.assertEqual(orders.all_orders(), [])

    def test_carts_and_autopay_need_a_sign_in(self):
        self.assertEqual(api.get("/cart?member=scott").status_code, 401)
        self.assertEqual(api.get("/ezepay/autopay?member=scott").status_code, 401)

    def test_the_old_open_texting_routes_are_gone(self):
        for path in ("/sms/register", "/sms/weekly"):
            self.assertIn(api.post(path, json={"phone": NEW}).status_code, (404, 405))

    def test_a_store_error_is_a_503_not_an_empty_page(self):
        with mock.patch.object(kv, "fetch", side_effect=kv.Unavailable("down")):
            self.assertEqual(api.get("/account/me", headers=self.scott).status_code, 503)


class Trip(Base):
    def test_the_report_only_says_what_was_recorded(self):
        from app.core import trip_report
        o = orders.add({"member": "scott", "customer": {"first": "Scott", "last": "Tester"}, "lines": [{"id": PID, "qty": 1}], "total": 0})
        orders.update(o["id"], status="delivered")
        r = trip_report.build(orders.get(o["id"]))
        self.assertIsNone(r["signature"])
        self.assertIsNone(r["licensee"])
        self.assertIsNone(r["id_check"])
        self.assertIsNone(r["times"]["end"])
        by = {c["label"]: c["status"] for c in r["checks"]}
        self.assertEqual(by["Consumer's handwritten signature obtained on the order"], "not_collected")
        self.assertEqual(by["Consumer's identity and age verified before transfer"], "not_collected")


class Phones(Base):
    def test_one_account_per_number(self):
        self.assertIsNone(accounts.create(people.PHONES["scott"], first="X", last="Y", email="x@example.com", plan="Val Monthly", id_checked_at=1.0))
