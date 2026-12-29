"""Customers' sign-in, joining, and what one customer can and can't see or do."""
import re
import time
from unittest import mock

from app.channels import sms_bridge
from app.core import passwords
from app.store import accounts, join_text, kv, orders
from tests import people
from tests.test_admin_access import OWNER, Base, api

NEW = "+16025550177"
PID = "flw-001"
SLOT = "11am - 1pm"


GOOD = "violet-canyon-82"


class JoinSteps(Base):
    def start(self, phone=NEW, username="New.Person", password=GOOD, confirm=None, headers=None, **kw):
        return api.post("/account/start", headers=headers or {}, json={"username": username, "password": password, "confirm": password if confirm is None else confirm, "phone": phone, **kw})

    def ticket(self, **kw):
        r = self.start(**kw)
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()["ticket"]

    def check_id(self, t, dob="1990-01-02", **kw):
        return api.post("/account/id", json={"ticket": t, "name": "New Person", "dob": dob, "sample": True}, **kw)

    def finish(self, t):
        return api.post("/account/join", json={"ticket": t, "email": "new@example.com", "plan": "Monthly"})

    def join(self, **kw):
        t = self.ticket(**kw)
        self.assertTrue(self.check_id(t).json()["ok"])
        r = self.finish(t)
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()

    def login(self, username="New.Person", password=GOOD, place=""):
        return api.post("/account/login", json={"username": username, "password": password}, headers={"x-club-visitor": place})

    def errors(self, **kw):
        r = self.start(**kw)
        self.assertGreaterEqual(r.status_code, 400)
        return r.json()["errors"]


class Joining(JoinSteps):
    def test_join_sign_out_and_back_in(self):
        t = self.ticket()
        self.assertEqual(self.finish(t).status_code, 409)  # no ID check yet
        self.assertTrue(self.check_id(t).json()["ok"])
        r = self.finish(t).json()
        a = r["account"]
        self.assertEqual((a["username"], a["first"], a["phone"]), ("New.Person", "New", "(602) 555-0177"))
        self.assertEqual(sms_bridge.state["outbox"], [])  # no code is texted
        h = {"x-member-session": r["token"]}
        api.put("/cart", headers=h, json={"lines": [{"id": PID, "qty": 2}]}).raise_for_status()
        self.assertEqual(self.finish(t).status_code, 401)  # the ticket is used up
        api.post("/account/logout", headers=h)
        self.assertEqual(api.get("/account/me", headers=h).status_code, 401)

        self.assertEqual(self.login(password="violet-canyon-83").status_code, 401)
        back = self.login("nEW.person").json()  # any case
        h = {"x-member-session": back["token"]}
        self.assertEqual(api.get("/account/me", headers=h).json(), a)
        self.assertEqual(api.get("/cart", headers=h).json()["lines"], [{"id": PID, "qty": 2}])
        self.assertEqual(api.get("/cart", headers=people.session("scott")).json()["lines"], [])

    def test_what_is_saved_holds_no_password(self):
        a = self.join()["account"]
        saved = "".join(kv._mem.values())
        self.assertNotIn(GOOD, saved)
        self.assertTrue(accounts.login("new.person")["hash"].startswith("scrypt$"))
        self.assertNotIn("scrypt", str(accounts.get(a["id"])))
        self.assertNotIn("scrypt", api.get("/admin/overview", headers=self.sign_in(OWNER)).text)

    def test_each_problem_is_named_beside_its_field(self):
        self.assertEqual(self.errors(confirm="other-canyon-82"), {"confirm": "The passwords don't match."})
        for weak in ("short1", "password123!", "12345678901", "onlyletters", "aaaa1111", "new.person99"):
            self.assertEqual(list(self.errors(password=weak)), ["password"], weak)
        for bad in ("", "ab", "has space", "1abc", "x" * 31, "<script>"):
            self.assertEqual(list(self.errors(username=bad)), ["username"], bad)
        self.assertEqual(set(self.errors(username="", password="x", phone="12")), {"username", "password", "phone"})

    def test_a_username_is_taken_in_any_case(self):
        self.join()
        self.assertIn("taken", self.errors(phone="+16025550178", username="NEW.PERSON")["username"])
        self.assertIn("already has an account", self.errors(username="someone.else")["phone"])

    def test_two_people_after_one_username(self):
        one, two = self.ticket(), self.ticket(phone="+16025550178")
        self.check_id(one), self.check_id(two)
        self.assertEqual(self.finish(one).status_code, 200)
        r = self.finish(two)
        self.assertEqual((r.status_code, list(r.json()["errors"])), (409, ["username"]))
        again = self.ticket(phone="+16025550178", username="second", ticket=two)  # their ID check is kept
        self.assertEqual(self.finish(again).json()["account"]["username"], "second")

    def test_joining_with_someone_elses_number_never_opens_their_account(self):
        t = self.ticket()
        self.check_id(t)
        accounts.create(NEW, first="First", last="Here", email="f@example.com", plan="Val Monthly", id_checked_at=1.0)
        r = self.finish(t)
        self.assertEqual((r.status_code, "token" in r.json(), list(r.json()["errors"])), (409, False, ["phone"]))

    def test_under_21_cant_join(self):
        t = self.ticket()
        self.assertFalse(self.check_id(t, dob=f"{time.gmtime().tm_year - 19}-01-02").json()["ok"])
        self.assertEqual(self.finish(t).status_code, 409)

    def test_a_sample_card_on_a_live_site_needs_a_signed_in_owner(self):
        from app.api import account
        self.staff()
        owner, staff = self.sign_in(OWNER), self.sign_in("+16025550102")
        card = {"ok": True, "problems": [], "fields": {"marked_sample": True}}
        body = {"name": "New Person", "dob": "1990-01-02"}
        with mock.patch.object(account, "SAMPLE_ID", False), mock.patch.object(account.id_api, "verify_document", side_effect=lambda _: {**card, "problems": []}):
            # typing the owner's number isn't enough
            for phone, h, may in ((NEW, {}, False), (OWNER, {}, False), (NEW, staff, False), (NEW, owner, True)):
                r = self.start(phone=phone, headers=h).json()
                self.assertEqual(r["sample_id"], may)
                self.assertEqual(api.post("/account/id", headers=h, json={"ticket": r["ticket"], **body, "image": "x" * 40}).json()["ok"], may)
                self.assertEqual(api.post("/account/id", headers=h, json={"ticket": r["ticket"], **body, "sample": True}).status_code, 200 if may else 400)

    # ---------- ID photos from a phone ----------

    def by_phone(self, step, **body):
        return api.post(f"/account/id/phone{step}", json=body)

    def link(self, t, name="New Person"):
        return self.by_phone("", ticket=t, name=name, dob="1990-01-02").json()["link"]

    def photos(self, link, ok=True, **more):
        from app.api import account
        got = {"ok": ok, "problems": [] if ok else ["The photo is blurry."], "fields": {"number": "D01234567", "name": "NEW PERSON"}}
        with mock.patch.object(account.id_api, "verify_document", return_value=got) as self.read:
            return self.by_phone("/photos", link=link, image="x" * 40, back="y" * 40, **more)

    def test_a_phone_takes_the_id_photos(self):
        t = self.ticket()
        link = self.link(t)
        state = lambda: self.by_phone("/state", ticket=t, link=link).json()["state"]
        self.assertEqual(state(), "waiting")
        self.assertEqual(self.by_phone("/open", link=link).json(), {"first": "New", "done": False})
        self.assertEqual(state(), "open")
        self.assertEqual(self.photos(link, ok=False).json(), {"passed": False, "problems": ["The photo is blurry."]})
        self.assertEqual((state(), self.finish(t).status_code), ("retry", 409))
        self.assertEqual(self.photos(link, name="Someone Else", dob="1980-01-01").json(), {"passed": True, "problems": []})
        asked = self.read.call_args.args[0]  # what the computer gave, whatever the phone says
        self.assertEqual((asked.name, asked.dob, asked.back), ("New Person", "1990-01-02", "y" * 40))
        self.assertEqual(state(), "done")
        self.assertTrue(self.by_phone("/open", link=link).json()["done"])
        self.assertTrue(self.photos(link, ok=False).json()["passed"])  # it can't be undone, or paid for, again
        self.read.assert_not_called()
        saved = "".join(kv._mem.values())
        for private in (link, "D01234567", "x" * 40, "y" * 40):
            self.assertNotIn(private, saved)
        self.assertEqual(self.finish(t).json()["account"]["first"], "New")
        self.assertEqual(self.by_phone("/open", link=link).status_code, 410)

    def test_a_phones_code_opens_nothing_else(self):
        t = self.ticket()
        link = self.link(t)
        self.assertEqual(self.finish(link).status_code, 401)
        self.assertEqual(self.check_id(link).status_code, 401)
        self.assertEqual(self.by_phone("/state", ticket=link, link=link).status_code, 401)
        self.assertEqual(self.by_phone("/open", link=t).status_code, 410)
        for wrong in ("", "made-up"):
            self.assertEqual((self.by_phone("/open", link=wrong).status_code, self.photos(wrong).status_code), (410, 410))
            self.read.assert_not_called()
        self.assertEqual(self.by_phone("", ticket="made-up", name="A B", dob="1990-01-02").status_code, 401)

    def test_only_the_newest_code_works(self):
        t = self.ticket()
        old, new = self.link(t), self.link(t, "Newer Name")
        self.assertEqual((self.by_phone("/open", link=old).status_code, self.photos(old).status_code), (410, 410))
        self.assertEqual(self.by_phone("/state", ticket=t, link=old).json()["state"], "ended")
        self.assertEqual(self.by_phone("/open", link=new).json()["first"], "Newer")
        # the details change while the photos are being read: that answer doesn't count
        from app.api import account
        def slow(_):
            self.link(t)
            return {"ok": True, "problems": [], "fields": {}}
        with mock.patch.object(account.id_api, "verify_document", side_effect=slow):
            self.assertEqual(self.by_phone("/photos", link=new, image="x" * 40).status_code, 410)
        self.assertEqual(self.finish(t).status_code, 409)

    def test_a_phones_code_runs_out(self):
        t = self.ticket()
        link, start = self.link(t), time.time()
        state = lambda: self.by_phone("/state", ticket=t, link=link).json()["state"]
        with mock.patch("time.time", return_value=start + 9 * 60):
            self.assertEqual(self.by_phone("/open", link=link).status_code, 200)  # scanned: 10 minutes from now
        with mock.patch("time.time", return_value=start + 18 * 60):
            self.assertEqual((self.by_phone("/open", link=link).status_code, state()), (200, "open"))  # which doesn't add more
        with mock.patch("time.time", return_value=start + 20 * 60):
            self.assertEqual((self.by_phone("/open", link=link).status_code, state()), (410, "ended"))

    def test_id_checks_from_a_phone_run_out(self):
        link = self.link(self.ticket())
        self.assertEqual([self.photos(link, ok=False).status_code for _ in range(11)][-2:], [200, 429])
        self.read.assert_not_called()

    def test_guessing_runs_out(self):
        self.join()
        for _ in range(passwords.PER_NAME_HERE):
            self.assertEqual(self.login(password="wrong-guess-1", place="9.9.9.9").status_code, 401)
        r = self.login(place="9.9.9.9")  # even the right one now
        self.assertEqual((r.status_code, r.headers["retry-after"]), (429, "900"))
        self.assertEqual(self.login(place="8.8.8.8").status_code, 200)  # the real person, elsewhere, still gets in

    def test_guessing_many_usernames_runs_out(self):
        got = [self.login(f"person{n}", "wrong-guess-1", "9.9.9.9").status_code for n in range(passwords.PER_PLACE + 1)]
        self.assertEqual((got[-2], got[-1]), (401, 429))

    def test_no_such_username_gets_the_same_answer(self):
        self.join()
        self.assertEqual(self.login("nobody.here").json(), self.login(password="wrong-guess-1").json())


class BackIn(JoinSteps):
    """A code texted to the account's number allows a new password, and nothing else."""

    def code(self, phone):
        n = len(self.sent(phone))
        request = api.post("/account/code", json={"phone": phone}).json()["request"]
        new = self.sent(phone)[n:]
        return request, re.match(r"\d{6}", new[0])[0] if new else "000000"

    def reset(self, phone):
        request, code = self.code(phone)
        self.assertEqual(api.post("/account/verify", json={"phone": phone, "request": request, "code": "nope"}).status_code, 401)
        r = api.post("/account/verify", json={"phone": phone, "request": request, "code": code}).json()
        self.assertNotIn("token", r)  # a code doesn't sign anyone in
        return r

    def change(self, r, password="amber-harbor-19", confirm=None, username=""):
        return api.post("/account/password", json={"reset": r["reset"], "username": username, "password": password, "confirm": confirm or password})

    def test_a_forgotten_password(self):
        old = {"x-member-session": self.join()["token"]}
        r = self.reset(NEW)
        self.assertEqual(r["username"], "New.Person")
        self.assertEqual(list(self.change(r, confirm="different-1x").json()["errors"]), ["confirm"])
        self.assertEqual(self.change(r).status_code, 200)
        self.assertEqual(self.change(r).status_code, 401)  # once
        self.assertEqual(api.get("/account/me", headers=old).status_code, 401)  # signed out everywhere else
        self.assertEqual(self.login().status_code, 401)
        self.assertEqual(self.login(password="amber-harbor-19").status_code, 200)

    def test_an_account_from_before_passwords_picks_a_username(self):
        self.join()
        r = self.reset(people.PHONES["scott"])
        self.assertEqual(r["username"], "")
        self.assertIn("taken", self.change(r, username="new.PERSON").json()["errors"]["username"])
        self.assertEqual(self.login().status_code, 200)  # and nothing of theirs was changed by trying
        self.assertEqual(self.change(r, username="scott.t").json()["account"]["id"], "scott")
        self.assertEqual(self.login("scott.t", "amber-harbor-19").json()["account"]["id"], "scott")

    def test_a_stranger_learns_nothing(self):
        r = api.post("/account/code", json={"phone": "+16025550188"})
        self.assertEqual((r.status_code, bool(r.json()["request"])), (200, True))
        self.assertEqual(sms_bridge.state["outbox"], [])

    def test_a_reset_ticket_cant_join_or_the_other_way(self):
        r = self.reset(people.PHONES["scott"])
        self.assertEqual(self.finish(r["reset"]).status_code, 401)
        self.assertEqual(self.change({"reset": self.ticket()}, username="abc").status_code, 401)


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


class TextToJoin(JoinSteps):
    """Joining takes a text to Val from the number they gave."""

    def setUp(self):
        super().setUp()
        p = mock.patch.object(sms_bridge, "NORA_NUMBER", "+16025550100")
        p.start()
        self.addCleanup(p.stop)

    def state(self, t):
        return api.post("/account/text/state", json={"ticket": t}).json()

    def test_no_account_until_their_number_texts(self):
        t = self.ticket()
        self.check_id(t)
        self.assertEqual(self.state(t), {"needed": True, "came": False, "number": "+16025550100"})
        for other in ("+16025550178", "new@example.com", "+446025550177"):
            join_text.heard(other)
        self.assertFalse(self.state(t)["came"])
        r = self.finish(t)
        self.assertEqual(r.status_code, 409)
        self.assertIn("Text Val from the mobile number", r.json()["message"])
        self.assertIsNone(accounts.by_phone(NEW))
        join_text.heard(NEW)
        self.assertTrue(self.state(t)["came"])
        self.assertEqual(self.finish(t).status_code, 200)
        self.assertFalse(join_text.came(NEW))  # not kept once they've joined

    def test_a_text_only_counts_while_joining_and_survives_going_back(self):
        join_text.heard(NEW)  # before they started: not noted at all
        self.assertFalse(any(k.startswith(join_text.KEY) for k in kv._mem))
        t = self.ticket()
        self.assertFalse(self.state(t)["came"])
        join_text.heard("(602) 555-0177")
        again = self.ticket(ticket=t, username="Newer.Person")
        self.assertTrue(self.state(again)["came"])
        other = self.ticket(ticket=again, phone="+16025550179")  # a different number needs its own text
        self.assertFalse(self.state(other)["came"])

    def test_the_text_is_heard_where_sendblue_sends_it(self):
        t = self.ticket()
        with mock.patch.object(sms_bridge, "HOSTED", True), mock.patch.object(sms_bridge.sendblue_sms, "SECRET", "made-up"):
            key = sms_bridge.sendblue_sms.webhook_key()
            body = {"from_number": NEW, "content": "Hi Val", "message_handle": "join-1", "is_outbound": False}
            self.assertEqual(api.post("/sms/sendblue", headers={"x-sendblue-key": "wrong"}, json=body).status_code, 403)
            self.assertFalse(join_text.came(NEW))
            self.assertEqual(api.post("/sms/sendblue", headers={"x-sendblue-key": key}, json={**body, "is_outbound": True}).status_code, 200)
            self.assertFalse(join_text.came(NEW))
            self.assertEqual(api.post("/sms/sendblue", headers={"x-sendblue-key": key}, json=body).status_code, 200)
        self.assertTrue(self.state(t)["came"])
        self.assertEqual(sms_bridge.state["outbox"], [])  # still a stranger: not answered

    def test_a_text_sendblue_didnt_deliver_is_looked_for(self):
        import datetime as dt
        t = self.ticket()
        at = lambda s: (dt.datetime.now(dt.timezone.utc) + dt.timedelta(seconds=s)).isoformat().replace("+00:00", "Z")  # noqa: E731
        rows = [{"from_number": NEW, "date_sent": at(-3600)}, {"from_number": "+16025550178", "date_sent": at(1)}, {"from_number": NEW}]
        with mock.patch.object(sms_bridge, "HOSTED", True), mock.patch.dict(sms_bridge.state, active=True), \
                mock.patch.object(sms_bridge.sendblue_sms, "recent_inbound", lambda n: rows) as _:
            self.assertFalse(self.state(t)["came"])  # an old text, and someone else's
            rows.insert(0, {"from_number": NEW, "date_sent": at(1)})
            self.assertFalse(self.state(t)["came"])  # Sendblue isn't asked again within seconds
            kv.delete("club:sms:look")
            self.assertTrue(self.state(t)["came"])
        with mock.patch.object(sms_bridge, "HOSTED", True), mock.patch.dict(sms_bridge.state, active=True), \
                mock.patch.object(sms_bridge.sendblue_sms, "recent_inbound", side_effect=RuntimeError("down")):
            kv.delete("club:sms:look")
            other = self.ticket(phone="+16025550179", username="Other.One")
            self.assertFalse(self.state(other)["came"])  # Sendblue being down is not an error for them

    def test_a_ticket_that_ended(self):
        self.assertEqual(api.post("/account/text/state", json={"ticket": "nope"}).status_code, 401)
