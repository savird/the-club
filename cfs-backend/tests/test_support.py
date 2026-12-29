"""Support shifts, call-backs, callers' carts and signup help, by text and on the dashboard.
Made-up 555 numbers, the in-memory store and dry-run texting: nothing is dialed or texted."""
import os
from unittest import mock

from app.agent import shop
from app.channels import admin_text
from app.store import admins, call_log, cart_codes, cart_store, guests, kv, shifts
from tests import people, test_admin_access, test_calls
from tests.fake_phone import Phone

ALEX, SAM, MEMBER = "+16025550111", "+16025550112", test_admin_access.MEMBER
GUEST, USUAL = test_calls.GUEST, test_calls.REP
BAKER, GUMMY = "flw-001", "edb-003"


class Base(test_admin_access.Base):
    def setUp(self):
        super().setUp()
        for name in ("_dial", "_report", "ring", "ask", "how"):
            setattr(self, name, getattr(test_calls.Calls, name).__get__(self))
        self.http, self.phone, self.pending = test_admin_access.api, Phone(post=self._report, pause=0), []
        env = mock.patch.dict(os.environ, test_calls.FAKE)
        net = mock.patch("app.channels.rep_call.urllib.request.urlopen", self._dial)
        for p in (env, net):
            p.start()
            self.addCleanup(p.stop)
        self.alex = admins.add(ALEX, "Alex", "staff", by="test")
        self.sam = admins.add(SAM, "Sam", "staff", by="test")

    async def staff_text(self, who, *texts):
        """Texts from someone already in admin mode; what the last one got back."""
        await self.enter(who)
        return "\n".join(await self.text(who, *texts))

    def rang(self):
        self.ask()
        return self.ring()["rang"][1:]


class Shifts(Base):
    async def test_im_working_turns_calls_on_and_confirms(self):
        self.assertEqual(self.rang(), [USUAL])  # nobody on: the usual support number
        for said in ("I'm working", "I\u2019m working.", "im on shift", "checking in", "working"):
            with self.subTest(said):
                self.assertIn("Support calls ring this phone", await self.staff_text(ALEX, said))
                self.forget_calls()
                self.assertEqual(self.rang(), [ALEX])
                await self.staff_text(ALEX, "off")
        self.assertEqual(self.customer, [])

    def forget_calls(self):
        """The log, and the limit on calls to one number."""
        for k in [k for k in kv._mem if k.startswith("club:calls")]:
            kv.delete(k)

    async def test_a_customer_saying_it_changes_nothing(self):
        await self.text(MEMBER, "I'm working")
        self.assertEqual((shifts.on_shift(), len(self.customer)), ([], 1))

    async def test_off_and_hand_off(self):
        await self.staff_text(ALEX, "I'm working")
        self.assertIn("Sam is on support now", await self.staff_text(ALEX, "hand off to Sam"))
        self.assertIn("Alex put you on support", self.sent(SAM)[-1])
        self.assertEqual(self.rang(), [SAM])
        await self.staff_text(SAM, "off")
        self.forget_calls()
        self.assertEqual(self.rang(), [USUAL])

    async def test_swapping_someone_who_is_sick(self):
        await self.staff_text(ALEX, "I'm working")
        self.assertIn("won't ring Alex", await self.staff_text(test_admin_access.OWNER, "swap Alex for Sam"))
        self.assertEqual(self.rang(), [SAM])
        self.assertIn("Support calls won't ring this phone", self.sent(ALEX)[-1])
        self.assertIn("isn't on the team list", await self.staff_text(SAM, "hand off to Robin"))
        self.assertEqual([p["name"] for p in shifts.on_shift()], ["Sam"])
        self.assertIn("Alex is on support now", await self.staff_text(SAM, "I'm sick, Alex is covering"))

    async def test_a_hand_off_while_a_call_is_being_placed(self):
        shifts.change(on=self.alex)
        self.ask()
        self.phone.behave(rep="ignores")
        real, swapped = self.phone.post, []

        def post(url, form):  # Alex's phone rings out just after Sam takes over
            if "step=after" in url and not swapped:
                swapped.append(1)
                shifts.change(on=self.sam, off=self.alex)
                self.phone.behave()
            return real(url, form)

        self.phone.post = post
        call = self.ring()
        self.assertEqual((call["rang"][1:], call["joined"]), ([ALEX, SAM], True))

    async def test_rings_the_next_person_then_gives_up(self):
        shifts.change(on=self.alex), shifts.change(on=self.sam)
        self.phone.behave(rep="ignores")
        self.assertEqual(self.rang(), [ALEX, SAM])
        self.assertEqual(call_log.all_calls()[0]["status"], "missed")

    async def test_off_means_off_even_for_the_usual_number(self):
        admins.add(USUAL, "Robin", "staff", by="test")
        await self.staff_text(USUAL, "off")
        r = self.ask()
        self.assertFalse(r["ok"])
        self.assertIn("couldn't place one", r["message"])
        self.assertEqual(self.pending, [])

    async def test_removing_a_number_takes_it_off(self):
        shifts.change(on=self.alex)
        admins.remove(ALEX)
        self.assertEqual(self.rang(), [USUAL])
        admins.add(ALEX, "Someone else", "staff", by="test")
        self.assertEqual(shifts.on_shift(), [])

    async def test_on_the_dashboard(self):
        h = self.sign_in(ALEX)
        on = lambda: [p["name"] for p in self.http.get("/admin/shift", headers=h).json()["team"] if p["since"]]  # noqa: E731
        self.http.post("/admin/shift", headers=h, json={"on": "6025550111"})
        self.assertEqual(on(), ["Alex"])
        self.http.post("/admin/shift", headers=h, json={"on": "6025550112", "off": "6025550111"})
        self.assertEqual((on(), self.rang()), (["Sam"], [SAM]))
        for bad in ({}, {"on": "6025550999"}):
            self.assertEqual(self.http.post("/admin/shift", headers=h, json=bad).status_code, 400)

    async def test_a_number_that_only_takes_calls(self):
        owner, staff, robin = self.sign_in(test_admin_access.OWNER), self.sign_in(ALEX), {"name": "Robin", "phone": "(602) 555-0177"}
        post = lambda h, path, body: self.http.post(f"/admin/shift{path}", headers=h, json=body)  # noqa: E731
        self.assertEqual(post(staff, "/people", robin).status_code, 403)  # only an owner can add one
        with mock.patch.dict(os.environ, {"SENDBLUE_FROM_NUMBER": "+16025550188"}):
            for bad in ({"name": "", "phone": "6025550177"}, {"name": "X", "phone": "123"}, {"name": "X", "phone": ALEX}, {"name": "X", "phone": "6025550188"}):
                self.assertEqual(post(owner, "/people", bad).status_code, 400)
        self.assertEqual(post(owner, "/people", robin).status_code, 200)
        self.assertEqual(post(owner, "/people", robin).status_code, 400)  # once
        self.assertEqual(self.rang(), [USUAL])  # added isn't on
        self.assertEqual(post(staff, "", {"on": "6025550177"}).status_code, 200)
        self.forget_calls()
        self.assertEqual(self.rang(), ["+16025550177"])
        self.assertIsNone(admins.get("6025550177"))  # no team access
        post(owner, "", {"on": "6025550112", "off": "6025550177"})
        self.forget_calls()
        self.assertEqual(self.rang(), [SAM])
        post(owner, "", {"on": "6025550177", "off": "6025550112"})
        self.assertNotIn("Text off", self.sent("+16025550177")[-1])  # their texts aren't commands
        self.assertEqual(self.http.delete("/admin/shift/people/6025550177", headers=staff).status_code, 403)
        self.assertEqual(self.http.delete("/admin/shift/people/6025550177", headers=owner).status_code, 200)
        self.forget_calls()
        self.assertEqual(self.rang(), [USUAL])

    async def test_the_usual_number_can_be_turned_off_and_on(self):
        h = self.sign_in(ALEX)
        usual = lambda: self.http.get("/admin/shift", headers=h).json()["usual"]  # noqa: E731
        self.assertEqual(usual(), USUAL[2:])
        self.http.post("/admin/shift", headers=h, json={"off": USUAL[2:]})
        self.assertIsNone(usual())
        self.assertFalse(self.ask()["ok"])  # nothing rings
        self.http.post("/admin/shift", headers=h, json={"on": USUAL[2:]})
        self.forget_calls()
        self.assertEqual(self.rang(), [USUAL])


class CallBacks(Base):
    async def test_on_shift_person_gets_the_number_once(self):
        shifts.change(on=self.alex)
        self.phone.behave(rep="ignores")
        self.rang()
        told = [t for t in self.sent(ALEX) if "Call back needed" in t]
        self.assertEqual(len(told), 1)
        self.assertIn("(602) 555-0123", told[0])
        self.assertEqual((self.sent(SAM), call_log.all_calls()[0]["told"]), ([], ["Alex"]))

    async def test_when_no_call_can_be_placed(self):
        shifts.change(on=self.alex)
        self.phone.behave(refuse=True)
        r = self.ask()
        self.assertIn("couldn't place the call", r["message"])
        self.assertIn("(602) 555-0123", self.sent(ALEX)[-1])

    async def test_asking_for_later_places_no_call(self):
        shifts.change(on=self.alex)
        events = []
        out = test_calls.run_tool("call_representative", {"phone": "602 555 0123", "later": True}, [], events.append)
        self.assertIn("No call was placed", out.content)
        self.assertEqual(self.pending, [])
        self.assertIn("asked for a call back", self.sent(ALEX)[-1])

    async def test_whoever_goes_on_next_hears_who_is_waiting(self):
        self.phone.behave(rep="ignores")
        self.rang()
        self.assertIn("(602) 555-0123", await self.staff_text(ALEX, "I'm working"))
        self.assertIn("called and nobody took it", await self.staff_text(ALEX, "callbacks"))


class Carts(Base):
    def setUp(self):
        super().setUp()
        self.one, self.two = ({**g, **cart_codes.issue(g["id"])} for g in (guests.create(), guests.create()))

    def lines(self, g):
        return {l["id"]: l["qty"] for l in cart_store.lines(g["id"])}

    async def test_text_and_dashboard_change_the_same_cart_only(self):
        name = shop.BY_ID[BAKER]["name"]
        said = await self.staff_text(ALEX, f"add 2 {name} to {self.one['code'].lower()}")
        self.assertIn(f"Added 2 x {name} to cart {self.one['code']}", said)
        h = self.sign_in(ALEX)
        r = self.http.post(f"/admin/guests/{self.one['code']}/cart", headers=h, json={"op": "add", "id": GUMMY, "qty": 1})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(self.lines(self.one), {BAKER: 2, GUMMY: 1})
        shown = {l["id"]: l["qty"] for l in r.json()["guest"]["cart"]["lines"]}
        self.assertEqual(shown, self.lines(self.one))
        text = await self.staff_text(ALEX, f"cart {self.one['code']}")
        self.assertTrue(name in text and shop.BY_ID[GUMMY]["name"] in text)
        await self.staff_text(ALEX, f"remove la baker from {self.one['code']}", "YES")
        self.assertEqual((self.lines(self.one), self.lines(self.two)), ({GUMMY: 1}, {}))
        self.assertEqual(cart_store.lines("scott"), [])

    async def test_no_code_means_the_caller_they_are_talking_to(self):
        shifts.change(on=self.alex)
        self.ask(guest=self.one["id"])
        call = call_log.all_calls()[0]
        self.assertIn("Whose cart?", await self.staff_text(ALEX, "add LA Baker"))
        self.http.post(f"/calls/texml?step=accept&call={call['id']}&key={call['key']}&rep=%2B16025550111", data={"Digits": "1"})
        await self.staff_text(ALEX, "add LA Baker")
        self.assertEqual(self.lines(self.one), {BAKER: 1})
        self.assertIn("Whose cart?", await self.staff_text(SAM, "add LA Baker"))  # Sam isn't on that call
        self.http.post(f"/calls/texml?step=after&call={call['id']}&key={call['key']}", data={})
        self.assertIn("Whose cart?", await self.staff_text(ALEX, "add LA Baker"))  # it's over
        self.assertEqual(self.lines(self.one), {BAKER: 1})

    async def test_it_asks_instead_of_guessing(self):
        for said, reply in ((f"add gummies to {self.one['code']}", "Which one?"), (f"add zzz to {self.one['code']}", "No product"),
                            ("add la baker to QQQQQQ", "No cart has the code QQQQQQ"), (f"add 99 la baker to {self.one['code']}", "Between 1 and 50"),
                            (f"remove la baker from {self.one['code']}", "Nothing in that cart")):
            self.assertIn(reply, await self.staff_text(ALEX, said))
        self.assertEqual((self.lines(self.one), self.lines(self.two)), ({}, {}))
        with mock.patch.dict(shop.BY_ID[BAKER], in_stock=False):
            self.assertIn("out of stock", await self.staff_text(ALEX, f"add la baker to {self.one['code']}"))

    async def test_follows_them_into_their_account(self):
        self.http.post("/guests/join", json={"guest": self.one["id"]}, headers=people.session("scott"))
        await self.staff_text(ALEX, f"add la baker to {self.one['code']}")
        self.assertEqual([l["id"] for l in cart_store.lines("scott")], [BAKER])

    async def test_signing_in_adds_the_guest_cart_to_the_saved_one_once(self):
        cart_store.replace("scott", [{"id": GUMMY, "qty": 2}], source="web")
        cart_store.replace(self.one["id"], [{"id": GUMMY, "qty": 1}, {"id": BAKER, "qty": 1}], source="web")
        h, join = people.session("scott"), {"guest": self.one["id"]}
        with mock.patch.object(cart_store, "join", side_effect=kv.Unavailable("down")):
            self.assertEqual(self.http.post("/guests/join", json=join, headers=h).status_code, 503)
        for _ in range(3):  # what it stopped before is done when asked again, and only once
            self.assertEqual({l["id"]: l["qty"] for l in self.http.post("/guests/join", json=join, headers=h).json()["lines"]}, {GUMMY: 3, BAKER: 1})
        cart_store.replace("scott", [], source="web")
        self.assertEqual(self.http.post("/guests/join", json=join, headers=h).json()["lines"], [])  # emptied since: stays empty
        self.assertEqual(self.http.post("/guests/join", json={"guest": self.two["id"]}, headers=h).json()["lines"], [])
        cart_store.replace("scott", [{"id": GUMMY, "qty": 49}], source="web")
        cart_store.join("scott", "g_other", [{"id": GUMMY, "qty": 9}])
        self.assertEqual(cart_store.lines("scott"), [{"id": GUMMY, "qty": 50}])

    async def test_a_customer_cant_change_carts_by_text(self):
        await self.text(MEMBER, f"add la baker to {self.one['code']}")
        self.assertEqual((self.lines(self.one), len(self.customer)), ({}, 1))

    async def test_found_by_code_or_number(self):
        self.ask(guest=self.one["id"])
        h = self.sign_in(ALEX)
        for q in (self.one["code"], "602-555-0123"):
            found = self.http.get("/admin/carts/find", headers=h, params={"q": q}).json()["carts"]
            self.assertEqual([(c["kind"], c["id"]) for c in found], [("guest", self.one["code"])], q)
            self.assertNotIn(self.one["id"], str(found))


class Signup(Base):
    async def test_only_name_email_and_mobile_can_be_sent(self):
        g, h = guests.create(), self.sign_in(ALEX)
        g |= cart_codes.issue(g["id"])
        url = f"/admin/guests/{g['code']}/details"
        self.assertEqual(self.http.patch(url, headers=h, json={"name": "Dana Test", "email": "dana@example.com", "mobile": "602 555 0140"}).status_code, 200)
        for k, v in {"password": "x", "bank": "Chase", "card": "4111", "account_number": "1", "routing": "1", "ssn": "1", "dob": "1990-01-01", "id_number": "1"}.items():
            self.assertEqual(self.http.patch(url, headers=h, json={k: v}).status_code, 422, k)
            self.assertEqual(self.http.patch(url, headers=h, json={"name": "Dana Test", k: v}).status_code, 422, k)
        for bad in ({"name": "4111 1111 1111 1111"}, {"mobile": "4111111111111111"}, {"email": "not an email"}):
            self.assertEqual(self.http.patch(url, headers=h, json=bad).status_code, 422, bad)
        self.assertEqual(self.http.post("/guests/details", json={"guest": g["id"]}).json(),
                         {"details": {"name": "Dana Test", "email": "dana@example.com", "mobile": "6025550140"}})
        self.assertEqual(self.http.post("/guests/details", json={"guest": g["code"]}).status_code, 404)  # a code opens nothing
        self.assertEqual(self.http.patch(url, json={"name": "X"}).status_code, 401)
        self.http.post("/guests/join", json={"guest": g["id"]}, headers=people.session("scott"))
        self.assertIsNone(guests.get(g["id"])["details"])  # not kept once they've joined
        self.assertEqual(self.http.patch(url, headers=h, json={"name": "X"}).status_code, 409)

    def test_no_text_command_touches_signup(self):
        self.assertFalse([c for c in admin_text.COMMANDS if c in ("password", "bank", "card", "signup")])
