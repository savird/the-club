"""Cart codes: who can open what, and for how long."""
import time
from unittest import mock

from app.agent import shop
from app.channels import support
from app.channels.team import TeamError
from app.store import cart_codes, cart_store, guests, kv
from tests import people, test_support

A, B = test_support.BAKER, test_support.GUMMY


class Codes(test_support.Base):
    def setUp(self):
        super().setUp()
        self.h = self.sign_in(test_support.ALEX)
        self.g = self.http.post("/guests").json()["id"]

    def code(self, guest=None, **kw):
        r = self.http.post("/cart/code", params={"guest": guest} if guest else {}, **kw)
        return r.json()["code"] if r.status_code == 200 else r.status_code

    def open(self, code, h=None):
        return self.http.get("/admin/guests", params={"code": code}, headers=h or self.h).json()

    def later(self, s):
        p = mock.patch("app.store.cart_codes.time.time", return_value=time.time() + s)
        p.start()
        self.addCleanup(p.stop)

    async def test_a_guest_and_a_member_each_open_their_own(self):
        people.add("idris")
        g, m = self.code(self.g), self.code(headers=people.session("scott"))
        self.assertRegex(g + m, f"^[{cart_codes.ALPHABET}]{{12}}$")
        self.assertEqual(self.code(self.g), g)  # the same one while it lasts
        for code, pid in ((g, A), (m, B)):
            r = self.http.post(f"/admin/guests/{code}/cart", headers=self.h, json={"op": "add", "id": pid})
            self.assertEqual(r.status_code, 200)
            self.assertNotIn(self.g, r.text)
        have = lambda c: [l["id"] for l in cart_store.lines(c)]  # noqa: E731
        self.assertEqual((have(self.g), have("scott"), have("idris")), ([A], [B], []))
        found = next(x for x in self.open(m)["guests"] if x["code"] == m)
        self.assertEqual((found["member"], found["guest"]), ("scott", False))

    async def test_only_the_owner_gets_one_and_only_staff_can_use_one(self):
        self.assertEqual((self.code(), self.code("g_" + "0" * 32)), (401, 404))
        c = self.code(self.g)
        self.assertEqual(self.http.get("/admin/guests", params={"code": c}).status_code, 401)
        self.assertEqual(self.http.post(f"/admin/guests/{c}/cart", json={"op": "add", "id": A}).status_code, 401)
        self.assertEqual(self.http.get("/cart", params={"guest": c}).status_code, 404)  # a code isn't the cart's key

    async def test_wrong(self):
        r = self.open("QQQQQQ")
        self.assertEqual((r["found"], r["guests"]), (None, []))
        self.assertIn("No cart has the code QQQQQQ", r["problem"])

    async def test_expired(self):
        c = self.code(self.g)
        self.later(cart_codes.TTL_S + 1)
        self.assertIn("has expired", self.open(c)["problem"])
        r = self.http.post(f"/admin/guests/{c}/cart", headers=self.h, json={"op": "add", "id": A})
        self.assertEqual((r.status_code, cart_store.lines(self.g)), (410, []))
        new = self.code(self.g)
        self.assertNotEqual(new, c)
        self.assertEqual(self.open(new)["found"], new)

    async def test_nearly_expired_gets_a_new_one_and_the_old_still_opens(self):
        c = self.code(self.g)
        self.later(cart_codes.TTL_S - 60)
        self.assertNotEqual(self.code(self.g), c)
        self.assertEqual(self.open(c)["found"], c)

    async def test_guesses_are_limited_everywhere_but_not_the_cart_already_open(self):
        c, other = self.code(self.g), self.code(self.http.post("/guests").json()["id"])
        self.open(c)
        for i in range(cart_codes.MISSES):
            self.assertIn("No cart", self.open(f"QQQQQ{cart_codes.ALPHABET[i]}")["problem"])
        self.assertIn("Too many", self.open(other)["problem"])  # even a right one
        self.assertEqual(self.http.post(f"/admin/guests/{other}/cart", headers=self.h, json={"op": "add", "id": A}).status_code, 429)
        self.assertEqual(self.http.get("/admin/carts/find", headers=self.h, params={"q": other}).status_code, 429)
        with self.assertRaises(TeamError):
            support.cart_named(other, self.alex)
        self.assertEqual(self.open(c)["found"], c)  # the call they're on goes on
        self.assertEqual(self.open(other, self.sign_in(test_support.SAM))["found"], other)  # it's per person

    async def test_out_of_stock_isnt_added_or_raised(self):
        c = self.code(self.g)
        post = lambda **b: self.http.post(f"/admin/guests/{c}/cart", headers=self.h, json=b)  # noqa: E731
        post(op="add", id=A, qty=2)
        with mock.patch.dict(shop.BY_ID[A], in_stock=False):
            for b in ({"op": "add", "qty": 1}, {"op": "set", "qty": 3}):
                r = post(id=A, **b)
                self.assertEqual((r.status_code, r.json()["message"]), (409, f"{shop.BY_ID[A]['name']} is out of stock."))
            self.assertEqual(post(op="set", id=A, qty=1).status_code, 200)  # fewer is fine
            r = self.http.post("/admin/cart", headers=self.h, json={"member": "scott", "op": "add", "id": A})
            self.assertEqual((r.status_code, cart_store.lines("scott")), (409, []))
        self.assertEqual(cart_store.lines(self.g), [{"id": A, "qty": 1}])

    async def test_a_missed_call_keeps_the_code_for_the_call_back(self):
        c = self.code(self.g)
        self.phone.behave(rep="ignores")
        self.ask(guest=self.g)
        self.ring()
        call = self.http.get("/admin/overview", headers=self.h).json()["calls"][0]
        self.assertEqual((call["status"], call["guest"]), ("missed", c))
        self.assertEqual(self.open(c)["found"], c)
