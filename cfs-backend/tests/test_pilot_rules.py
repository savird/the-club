"""The pilot's rules (app/store/pilot_rules.py) where they're applied: joining, ordering, the website's data, trip reports and /admin/pilot."""
import json
from concurrent.futures import ThreadPoolExecutor
from unittest import mock

from app.api import admin
from app.core import trip_report
from app.store import accounts, kv, orders, pilot, pilot_rules
from tests import people
from tests.test_accounts import JoinSteps
from tests.test_admin_access import OWNER, STAFF, Base, api
from tests.test_pilot import at, web, SCOTT

ONE, TWO, OTHER = "+16025550181", "+16025550182", "+16025550183"
LIST = ["(602) 555-0181", "602-555-0182"]


class Joining(JoinSteps):
    def ready(self, phone, name):
        t = self.ticket(phone=phone, username=name)
        self.check_id(t)
        return t

    def test_off_the_list_applies_to_nobody(self):
        pilot_rules.save({"numbers": LIST, "max_members": 1})
        self.assertEqual(self.finish(self.ready(OTHER, "not.listed")).status_code, 200)
        self.assertEqual(pilot_rules.joined(), 0)

    def test_only_a_listed_number_can_start(self):
        pilot_rules.save({"on": True, "numbers": LIST, "closed_message": "Invited people only."})
        r = self.start(phone=OTHER)
        self.assertEqual((r.status_code, r.json()["errors"]), (403, {"phone": "Invited people only."}))
        self.assertNotIn("ticket", r.json())
        self.assertEqual(self.start(phone=ONE).status_code, 200)
        self.assertIn("already has an account", self.start(phone=people.PHONES["scott"]).json()["errors"]["phone"])

    def test_the_places_run_out_and_a_join_sent_twice_counts_once(self):
        pilot_rules.save({"on": True, "numbers": LIST, "max_members": 1})
        one, two = self.ready(ONE, "first.one"), self.ready(TWO, "second.one")
        self.assertEqual(self.finish(one).status_code, 200)
        r = self.finish(two)
        self.assertEqual((r.status_code, r.json()["errors"]), (403, {"phone": pilot_rules.CLOSED}))
        self.assertIsNone(accounts.by_phone(TWO))
        self.assertEqual(pilot_rules.joined(), 1)

    def test_an_answer_that_got_lost_is_given_again(self):
        from app.api import account
        pilot_rules.save({"on": True, "numbers": LIST, "max_members": 1})
        t = self.ready(ONE, "first.one")
        with mock.patch.object(account.member_auth, "end_ticket"):  # the second tap arrives before the ticket is ended
            first, again = self.finish(t), self.finish(t)
        self.assertEqual((first.status_code, again.status_code), (200, 200))
        self.assertEqual(first.json()["account"]["id"], again.json()["account"]["id"])
        self.assertEqual(pilot_rules.joined(), 1)

    def test_two_after_the_last_place(self):
        pilot_rules.save({"on": True, "numbers": LIST, "max_members": 1})
        tickets = [self.ready(ONE, "first.one"), self.ready(TWO, "second.one")]
        with ThreadPoolExecutor(2) as pool:
            got = sorted(r.status_code for r in pool.map(self.finish, tickets))
        self.assertEqual((got, pilot_rules.joined()), ([200, 403], 1))

    def test_taken_off_the_list_while_joining(self):
        pilot_rules.save({"on": True, "numbers": LIST})
        t = self.ready(ONE, "first.one")
        pilot_rules.save({"numbers": LIST[1:]})
        self.assertEqual(self.finish(t).status_code, 403)

    def test_an_unreadable_list_lets_nobody_in(self):
        t = self.ready(ONE, "first.one")
        with mock.patch.object(pilot_rules, "settings", side_effect=kv.Unavailable("down")):
            self.assertEqual((self.start(phone=TWO, username="x.y.z").status_code, self.finish(t).status_code), (503, 503))
        self.assertIsNone(accounts.by_phone(ONE))


class Ordering(Base):
    def setUp(self):
        super().setUp()
        SCOTT.update(people.session("scott"))
        p = mock.patch.dict(kv._mem_exp, clear=True)
        p.start()
        self.addCleanup(p.stop)

    def test_one_order_each_a_day(self):
        pilot_rules.save({"on": True, "numbers": [people.PHONES["scott"]]})
        with at(0, 9):
            first = web(key="tap-1")
            self.assertEqual(first.status_code, 200)
            self.assertEqual(web(key="tap-1").json()["id"], first.json()["id"])  # the same tap, sent again
            r = web(key="tap-2")
            self.assertEqual(r.status_code, 409)
            self.assertIn(pilot_rules.ONE_EACH, r.json()["message"])
            orders.update(first.json()["id"], status="canceled")
            self.assertEqual(web(key="tap-3").status_code, 200)
            self.assertEqual(web(key="tap-4").status_code, 409)
        with at(1, 9):
            self.assertEqual(web(key="tap-5").status_code, 200)
            pilot_rules.save({"one_order": False})
            self.assertEqual(web(key="tap-6").status_code, 200)

    def test_only_listed_members_order_and_off_means_anyone(self):
        pilot_rules.save({"on": True, "numbers": LIST})
        r = web()
        self.assertEqual(r.status_code, 409)
        self.assertIn(pilot_rules.CLOSED, r.json()["message"])
        pilot_rules.save({"on": False})
        self.assertEqual((web().status_code, web().status_code), (200, 200))

    def test_order_hours_still_apply_first(self):
        pilot.save("09:00", "11:00", None, None)
        pilot_rules.save({"on": True, "numbers": [people.PHONES["scott"]]})
        with at(0, 11):
            self.assertIn("9 AM to 11 AM", web().json()["message"])

    def test_unreadable_rules_block(self):
        with mock.patch.object(pilot_rules, "order_problem", side_effect=kv.Unavailable("down")):
            self.assertEqual(web().status_code, 409)
        self.assertEqual(orders.all_orders(), [])


class Page(Base):
    def put(self, **changes):
        return api.put("/admin/pilot/rules", headers=self.owner, json=changes)

    def setUp(self):
        super().setUp()
        self.staff()
        self.owner = self.sign_in(OWNER)

    def test_owners_only(self):
        for h, code in (({}, 401), (self.sign_in(STAFF), 403)):
            self.assertEqual(api.get("/admin/pilot/rules", headers=h).status_code, code)
            self.assertEqual(api.put("/admin/pilot/rules", headers=h, json={"on": True}).status_code, code)
        self.assertEqual(pilot_rules.settings(), pilot_rules.DEFAULTS)

    def test_what_the_page_reads_and_saves(self):
        people.driver("d1")
        d = api.get("/admin/pilot/rules", headers=self.owner).json()
        self.assertEqual((d["settings"], d["joined"]), (json.loads(json.dumps(pilot_rules.DEFAULTS)), 0))
        self.assertIn({"id": "d1", "name": people.DRIVERS["d1"]}, d["drivers"])
        s = self.put(on=True, numbers=[*LIST, "", "+1 602 555 0181"], license={"name": " Test Dispensary ", "number": "T-1 "}, agents={"d1": " A-1 ", "d2": " "}).json()["settings"]
        self.assertEqual((s["on"], s["numbers"]), (True, ["6025550181", "6025550182"]))
        self.assertEqual((s["license"], s["agents"]), ({"name": "Test Dispensary", "number": "T-1"}, {"d1": "A-1"}))
        s = self.put(max_members=4).json()["settings"]  # the rest stays
        self.assertEqual((s["max_members"], s["on"], len(s["numbers"])), (4, True, 2))
        self.assertEqual(self.put(numbers=[]).json()["settings"]["numbers"], [])
        self.assertFalse(self.put(on=False).json()["settings"]["on"])

    def test_a_mistake_changes_nothing(self):
        for body, words in (({"numbers": [*LIST, "555-01"]}, "555-01"), ({"max_members": 0}, "between 1"), ({"pickup": {"name": "", "address": "x"}}, "name and address")):
            r = self.put(on=True, **body)
            self.assertEqual(r.status_code, 400)
            self.assertIn(words, r.json()["message"])
        self.assertEqual(pilot_rules.settings(), pilot_rules.DEFAULTS)

    def test_the_server_finds_the_pickup_address(self):
        was = pilot_rules.DEFAULTS["pickup"]
        with mock.patch.object(admin.geocode, "find") as find:
            r = self.put(pickup={"name": "Side door", "address": was["address"], "location": [-111.0, 32.0]})
            self.assertEqual(r.json()["settings"]["pickup"], {"name": "Side door", "address": was["address"], "location": was["location"]})
            find.assert_not_called()
            find.return_value = [-112.0, 33.5]
            self.assertEqual(self.put(pickup={"name": "Side door", "address": "1 Test Street, Phoenix, AZ 85004"}).json()["settings"]["pickup"]["location"], [-112.0, 33.5])
            for nowhere, words in ((None, "find that pickup address"), ([-74.0, 40.7], "isn't in Arizona")):
                find.return_value = nowhere
                r = self.put(pickup={"name": "Side door", "address": "2 Test Street"})
                self.assertEqual(r.status_code, 400)
                self.assertIn(words, r.json()["message"])
        self.assertEqual(pilot_rules.pickup()["address"], "1 Test Street, Phoenix, AZ 85004")

    def test_the_website_hears_free_or_not_and_no_numbers(self):
        pilot_rules.save({"on": True, "numbers": LIST})
        for free in (True, False):
            self.put(free_membership=free)
            d = api.get("/data").json()
            self.assertEqual(d["settings"]["membership"]["free"], free)
            self.assertEqual(api.get("/settings").json()["membership"]["free"], free)
            self.assertNotIn("6025550181", json.dumps(d))
        self.assertEqual(d["settings"]["membership"]["monthly"], 12)


class Report(Base):
    def report(self):
        people.driver("d1")
        o = orders.add({"member": "scott", "customer": {"first": "Scott", "last": "Tester"}, "lines": [], "total": 0})
        orders.update(o["id"], driver={"id": "d1", "name": "Marco", "vehicle": "", "plate": ""}, set_driver=True, status="delivered")
        return trip_report.build(orders.get(o["id"]))

    def test_the_licenses_an_owner_entered(self):
        r = self.report()
        self.assertEqual((r["licensee"], r["agent"]["card"]), (None, None))
        pilot_rules.save({"license": {"name": "Test Dispensary", "number": ""}, "agents": {"d2": "A-2"}})
        r = self.report()
        self.assertEqual((r["licensee"], r["agent"]["card"]), (None, None))  # half of it isn't enough, nor someone else's
        pilot_rules.save({"license": {"name": "Test Dispensary", "number": "T-1"}, "agents": {"d1": "A-1"}})
        r = self.report()
        self.assertEqual((r["licensee"]["name"], r["licensee"]["license"], r["agent"]["card"]), ("Test Dispensary", "T-1", "A-1"))
        self.assertEqual(r["licensee"]["address"], pilot_rules.pickup()["address"])
        self.assertEqual(next(c for c in r["checks"] if "agent license" in c["label"])["status"], "not_collected")  # nobody checked it's current
        self.assertTrue(trip_report.verify(r))
