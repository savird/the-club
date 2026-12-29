"""Stock: from the menu's answer to what may be ordered. A made-up menu; nothing goes to the real one."""
import io
import json
import os
import time
import unittest
import urllib.error
from unittest import mock

from fastapi.testclient import TestClient

from app import stock
from app.agent import shop
from app.channels import ordering
from app.main import app
from app.stock import matching, service, sources
from app.store import kv, orders
from tests import people, test_calls

SF = sources.SolFlowerUniversity
A, B = "flw-001", "edb-003"
OZ = {"3.5g": "1/8oz", "7g": "1/4oz", "14g": "1/2oz", "28g": "1oz"}
TYPE = {v: k for k, v in sources.CATEGORY.items() if k != "Apparel"}


def listed(pid, qty, **kw):
    """One of our products as the menu would list it."""
    p = shop.BY_ID[pid]
    s = matching.size(p["format"])
    return {"id": f"m-{pid}", "DispensaryID": SF.STORE, "brandName": "Copperstate" if p["house_brand"] else p["brand"], "Name": p["name"],
            "type": TYPE[p["category"]], "POSMetaData": {"children": [{"option": OZ.get(s, s), "quantityAvailable": qty}]}, **kw}


class Menu:
    """Stands in for the store's website."""
    def __init__(self):
        self.products, self.fail, self.body, self.asked = [], None, None, []

    def __call__(self, req, timeout=0):
        from urllib.parse import parse_qs, urlsplit
        v = json.loads(parse_qs(urlsplit(req.full_url).query)["variables"][0])
        self.asked.append(v)
        if self.fail:
            raise urllib.error.HTTPError(req.full_url, self.fail, "no", {}, io.BytesIO())
        if self.body is not None:
            return io.BytesIO(self.body)
        f, n = v["productsFilter"], v["perPage"]
        all_ = [p for p in self.products if not f["productIds"] or p["id"] in f["productIds"]]
        return io.BytesIO(json.dumps({"data": {"filteredProducts": {"products": all_[v["page"] * n:][:n], "queryInfo": {
            "totalPages": -(-len(all_) // n), "totalCount": len(all_)}}}}).encode())


class Base(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        people.fresh(), people.add("scott")
        self.menu, self.http = Menu(), TestClient(app)
        self.menu.products = [listed(A, 5), listed(B, 0)]
        for p in (mock.patch.dict(os.environ, STOCK_SOURCE="solflower"), mock.patch("app.stock.sources.urllib.request.urlopen", self.menu),
                  mock.patch.object(SF, "PAUSE_S", 0), mock.patch.object(service, "RETRY_S", (0, 0))):
            p.start()
            self.addCleanup(p.stop)

    staff = test_calls.Calls.staff

    def is_(self, pid):
        s = stock.get_stock(pid)
        return s["status"], s["why"]

    def check(self):
        kv.delete("club:stock:gap")
        return stock.refresh()

    def later(self, s):
        """As if the last check was this long ago."""
        kv.change(service.MENU, lambda m: {**m, "at": m["at"] - s})

    async def order(self, *lines):
        from app.store import accounts
        me = accounts.get("scott")
        return await ordering.place(me, [{"id": i, "qty": q} for i, q in lines], source="web", day="Today", slot=ordering.SLOTS["Today"][0],
                                    address=me["addresses"][0], code="PILOT")


class Known(Base):
    def test_in_out_and_when(self):
        self.assertTrue(self.check()["ok"])
        self.assertEqual((self.is_(A), self.is_(B)), (("in_stock", "live"), ("out_of_stock", "live")))
        self.assertRegex(stock.get_stock(A)["checkedAt"], r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$")
        self.assertEqual({v["productsFilter"]["dispensaryId"] for v in self.menu.asked}, {"667decd2a2b819deccd5c5ea"})

    def test_off_the_menu_after_being_matched_is_out(self):
        self.check()
        self.menu.products.pop(0)
        self.check()
        self.assertEqual(self.is_(A), ("out_of_stock", "live"))

    def test_every_page_is_read_one_at_a_time(self):
        self.menu.products += [listed(B, 1, id=f"x{i}", Name=f"Other {i}") for i in range(230)]
        self.assertEqual(self.check()["items"], 232)
        self.assertEqual([v["page"] for v in self.menu.asked], [0, 1, 2])

    def test_not_asked_again_too_soon(self):
        self.check()
        self.assertFalse(stock.refresh()["ran"])
        self.assertEqual(len(self.menu.asked), 1)


class Unknown(Base):
    def test_whenever_it_isnt_certain(self):
        self.assertEqual(self.is_(A), ("unknown", "never_checked"))
        self.check()
        self.assertEqual(self.is_("nope-999"), ("unknown", "no_match"))
        self.later(service.STALE_S + 1)
        self.assertEqual(self.is_(A), ("unknown", "stale"))
        self.check()
        self.assertEqual(self.is_(A)[0], "in_stock")
        self.menu.fail = 500
        self.check()
        self.later(service.STALE_S + 1)
        self.assertEqual((self.is_(A), self.is_(B)), (("in_stock", "live"), ("out_of_stock", "live")))  # the last good check, for 2 hours
        self.later(service.GRACE_S - service.STALE_S)
        self.assertEqual(self.is_(A), ("unknown", "failed"))
        kv.delete(service.MENU)
        self.assertEqual(self.is_(A), ("unknown", "never_checked"))  # nothing good to go back to
        self.menu.fail = None
        self.check()
        self.assertEqual(self.is_(A)[0], "in_stock")

    def test_answers_that_cant_be_trusted(self):
        short = {"data": {"filteredProducts": {"products": [listed(A, 5)], "queryInfo": {"totalPages": 1, "totalCount": 50}}}}
        for body in (b"", b"<html>oops</html>", b"{}", json.dumps(short).encode()):
            self.menu.body = body
            self.assertFalse(self.check()["ok"], body)
            self.assertEqual(self.is_(A)[0], "unknown")

    def test_another_store_is_never_used(self):
        self.menu.products = [listed(A, 5, DispensaryID="tempe-other")]
        self.assertFalse(self.check()["ok"])
        self.assertEqual(self.is_(A)[0], "unknown")

    def test_no_count_shown(self):
        self.menu.products = [listed(A, None)]
        self.check()
        self.assertEqual(self.is_(A), ("unknown", "no_count"))

    def test_store_down(self):
        self.check()
        with mock.patch.object(kv, "fetch_all", side_effect=kv.Unavailable("down")):
            self.assertEqual(self.is_(A)[0], "unknown")

    def test_nothing_is_on_by_default(self):
        with mock.patch.dict(os.environ):
            del os.environ["STOCK_SOURCE"]
            self.assertEqual((self.is_(A), stock.refresh()["ran"], self.menu.asked), (("unknown", "off"), False, []))
        with mock.patch.dict(os.environ, STOCK_SOURCE="catalog", VERCEL="1"):
            self.assertEqual(self.is_(A), ("unknown", "off"))  # the test setting never works on the live site

    def test_the_live_site_uses_the_menu_unless_its_turned_off(self):
        for env, want in (({"VERCEL_ENV": "production"}, "solflower"), ({"VERCEL_ENV": "preview"}, "off"), ({}, "off"),
                          ({"VERCEL_ENV": "production", "STOCK_SOURCE": "off"}, "off"), ({"VERCEL_ENV": "production", "STOCK_SOURCE": "typo"}, "off")):
            with mock.patch.dict(os.environ, {"STOCK_SOURCE": "", "VERCEL_ENV": "", **env}):
                self.assertEqual(sources.setting(), want, env)

    def test_names_the_menu_page_and_nothing_of_ours(self):
        with mock.patch("app.stock.sources.urllib.request.urlopen", side_effect=self.menu) as net:
            self.check()
        sent = net.call_args.args[0]
        self.assertEqual(sent.headers, {"User-agent": "stock-check/1.0", "Content-type": "application/json", "Referer": SF.MENU})

    def test_tests_cant_reach_the_real_menu(self):
        self.assertEqual(SF.SITE, "http://127.0.0.1:9")

    def test_shoppers_see_it_as_not_in_stock(self):
        p = next(x for x in self.http.get("/data").json()["catalog"] if x["id"] == A)
        self.assertEqual((p["in_stock"], p["stock"]), (False, {"status": "unknown", "checkedAt": None}))
        self.assertEqual(shop.search_catalog(in_stock_only=True), [])
        self.assertEqual(self.http.get(f"/stock?ids={A}").json(), {A: {"status": "unknown", "checkedAt": None}})


class Blocked(Base):
    def test_a_refusal_stops_checks_until_an_owner_resumes(self):
        self.check()
        for how in ({"fail": 403}, {"fail": 429}, {"fail": None, "body": b"<title>Just a moment</title> cf-chl captcha"}):
            for k, v in how.items():
                setattr(self.menu, k, v)
            self.assertTrue(self.check()["blocked"], how)
            self.assertEqual(self.is_(A), ("unknown", "blocked"))
            n = len(self.menu.asked)
            self.assertFalse(self.check()["ran"])
            stock.recheck([A])
            self.assertEqual(len(self.menu.asked), n)
            self.assertEqual(self.http.post("/admin/stock/resume", headers=self.staff()).status_code, 200)
            self.assertEqual(self.is_(A)[0], "unknown")  # not back until a check has worked
        self.menu.body = None
        self.check()
        self.assertEqual(self.is_(A)[0], "in_stock")

    def test_a_plain_failure_is_tried_again(self):
        real, tries = self.menu.__class__.__call__, []
        def flaky(req, timeout=0, how=None):
            tries.append(1)
            if len(tries) < 3:
                if how == "timeout":
                    raise TimeoutError("timed out")
                return io.BytesIO(b"{" if how == "half" else json.dumps({"data": {"filteredProducts": {"products": [], "queryInfo": {"totalPages": 1, "totalCount": 2}}}}).encode())
            return real(self.menu, req, timeout)
        for how in ("timeout", "half", "incomplete"):
            tries.clear()
            with mock.patch("app.stock.sources.urllib.request.urlopen", lambda req, timeout=0: flaky(req, timeout, how)), \
                 mock.patch("app.channels.support.text") as text:
                self.assertTrue(self.check()["ok"], how)
            self.assertEqual((len(tries), text.call_count), (3, 0), how)

    def test_what_isnt_tried_again(self):
        for code, asked in ((500, 3), (503, 3), (404, 1), (403, 1), (429, 1)):
            kv.delete(service.STATE)
            self.menu.fail, self.menu.asked = code, []
            self.assertFalse(self.check()["ok"])
            self.assertEqual(len(self.menu.asked), asked, code)

    def test_no_more_tries_once_time_is_short(self):
        self.menu.fail = 500
        with mock.patch.object(service, "RETRY_WITHIN_S", -1):
            self.check()
        self.assertEqual(len(self.menu.asked), 1)

    def test_owners_are_told_once_when_it_starts_and_when_it_ends(self):
        from app.store import admins
        owners = [a["phone"] for a in admins.all_admins() if a["role"] == admins.OWNER]
        self.assertTrue(owners)
        with mock.patch("app.channels.support.text") as text:
            self.check()
            text.assert_not_called()
            self.menu.fail = 500
            self.check(), self.check()
            self.assertEqual([c.args[0]["phone"] for c in text.call_args_list], owners)
            self.assertIn("HTTP 500", text.call_args.args[1])
            self.assertIn("next 120 minutes shoppers still see the last count", text.call_args.args[1])
            self.menu.fail = None
            text.reset_mock(), self.check(), self.check()
            self.assertEqual(text.call_count, len(owners))
            self.assertIn("again", text.call_args.args[1])
            self.menu.fail = 403
            text.reset_mock(), self.check()
            self.assertIn("until an owner allows them", text.call_args.args[1])
        with mock.patch("app.channels.support.text", side_effect=RuntimeError("no line")):
            kv.delete(service.STATE)
            self.assertFalse(self.check()["ok"])  # still recorded

    def test_the_switch_still_works(self):
        self.menu.fail = 403
        self.check()
        h = self.staff()
        self.http.post(f"/admin/stock/{A}/manual", headers=h, json={"status": "in_stock"})
        self.assertEqual(self.is_(A), ("in_stock", "manual"))
        with mock.patch("app.stock.service.time.time", return_value=time.time() + service.MANUAL_IN_S + 1):
            self.assertEqual(self.is_(A)[0], "unknown")  # "in stock" by hand wears off
        self.http.post(f"/admin/stock/{A}/manual", headers=h, json={"status": "out_of_stock"})
        with mock.patch("app.stock.service.time.time", return_value=time.time() + 10 * service.MANUAL_IN_S):
            self.assertEqual(self.is_(A)[0], "out_of_stock")  # "out of stock" doesn't
        self.http.post(f"/admin/stock/{A}/manual", headers=h, json={"status": None})
        self.assertEqual(self.is_(A)[0], "unknown")

    def test_many_at_once(self):
        h, post = self.staff(), lambda b, **k: self.http.post("/admin/stock/manual", json=b, **k)
        self.assertEqual(post({"ids": [A, B], "status": "in_stock"}, headers=h).json(), {"ok": True, "changed": 2})
        self.assertEqual((self.is_(A), self.is_(B)), (("in_stock", "manual"),) * 2)
        row = next(r for r in self.http.get("/admin/stock", headers=h).json()["rows"] if r["id"] == A)
        self.assertAlmostEqual(row["manual"]["until"] - row["manual"]["at"], service.MANUAL_IN_S)
        self.assertEqual(post({"ids": [A, "nope-999"], "status": "out_of_stock"}, headers=h).status_code, 404)
        self.assertEqual(self.is_(A)[0], "in_stock")  # all or nothing
        self.assertEqual(post({"ids": [], "status": "in_stock"}, headers=h).status_code, 422)
        self.assertEqual(post({"ids": [A], "status": None}, headers=h).status_code, 200)
        self.assertEqual((self.is_(A)[0], self.is_(B)[0]), ("unknown", "in_stock"))


class Matching(Base):
    def test_sizes(self):
        for same in (("1/8oz", "3.5 g (1/8 oz)"), (".5g", "0.5 g pod"), ("100mg", "100 mg pack"), ("each", "1 each"), ("l", "Large")):
            self.assertEqual(*map(matching.size, same))
        self.assertNotEqual(matching.size("0.5g"), matching.size("14 × 0.5 g pre-rolls"))
        self.assertNotEqual(matching.size("1g"), matching.size("1mg"))

    def test_any_difference_or_doubt_is_flagged_not_guessed(self):
        for change in ({"brandName": "Someone Else"}, {"Name": shop.BY_ID[A]["name"] + " Smalls"}, {"type": "Edible"},
                       {"POSMetaData": {"children": [{"option": "1oz", "quantityAvailable": 5}]}}):
            kv.delete(service.MATCHES)
            self.menu.products = [listed(A, 5, **change)]
            self.check()
            self.assertEqual(self.is_(A), ("unknown", "no_match"), change)
        self.menu.products = [listed(A, 5), listed(A, 0, id="twin")]
        self.check()
        self.assertEqual(self.is_(A), ("unknown", "no_match"))
        row = next(r for r in self.http.get("/admin/stock", headers=self.staff()).json()["rows"] if r["id"] == A)
        self.assertEqual((row["match"], {c["ref"] for c in row["candidates"]}), (None, {f"m-{A}", "twin"}))

    def test_a_persons_choice_stays(self):
        self.menu.products = [listed(A, 5), listed(A, 0, id="other", Name="Renamed Thing")]
        self.check()
        h, key = self.staff(), "other|" + self.menu.products[1]["POSMetaData"]["children"][0]["option"]
        self.assertEqual(self.http.post(f"/admin/stock/{A}/match", headers=h, json={"key": key}).status_code, 200)
        self.check()
        self.assertEqual(self.is_(A)[0], "out_of_stock")
        self.http.post(f"/admin/stock/{A}/match", headers=h, json={"key": None})
        self.check()
        self.assertEqual(self.is_(A), ("unknown", "no_match"))
        self.assertEqual(self.http.post(f"/admin/stock/{A}/match", headers=h, json={"key": "made|up"}).status_code, 409)

    def test_only_the_team(self):
        for path in ("", "/refresh", "/resume", "/manual", f"/{A}/manual", f"/{A}/match"):
            r = self.http.get("/admin/stock") if not path else self.http.post(f"/admin/stock{path}", json={})
            self.assertEqual(r.status_code, 401, path)


class Checkout(Base):
    async def test_unknown_is_out_of_stock_to_shoppers(self):
        from app.agent import shop
        from app.agent.tools import run_tool
        from app.channels import support
        from app.store import cart_store
        name = shop.BY_ID[A]["name"]
        cart, events = [], []
        r = run_tool("add_to_cart", {"items": [{"id": A, "qty": 1}]}, cart, events.append)  # chat, voice and text
        self.assertTrue(r.is_error)
        self.assertIn(f"{name} is out of stock.", r.content)
        self.assertEqual((cart, events), ([], []))
        had = [{"id": A, "qty": 2}]  # put in before the check lapsed: fewer is fine, more isn't
        self.assertTrue(run_tool("update_quantity", {"id": A, "qty": 3}, had, events.append).is_error)
        self.assertEqual((had, events), ([{"id": A, "qty": 2}], []))
        self.assertFalse(run_tool("update_quantity", {"id": A, "qty": 1}, had, events.append).is_error)
        self.assertIn(A, [p["id"] for p in shop.search_catalog(query=name)])  # still shown
        self.assertFalse(shop.product_view(shop.BY_ID[A])["in_stock"])
        self.assertNotIn("unknown", str(shop.product_view(shop.BY_ID[A])))
        with self.assertRaises(ordering.Refused) as e:
            await self.order((A, 1))
        self.assertEqual(str(e.exception), f"{name} is out of stock.")
        for op in ("add", "set"):
            with self.assertRaisesRegex(support.TeamError, "out of stock.*Stock page") as t:
                support.change_cart("scott", op, A, 1)
            self.assertEqual(t.exception.status, 409)
        self.assertEqual(cart_store.lines("scott"), [])
        stock.set_manual(A, "in_stock", "+16025550101")
        support.change_cart("scott", "add", A, 1)
        self.assertEqual(cart_store.lines("scott"), [{"id": A, "qty": 1}])
        stock.set_manual(A, None, "+16025550101")
        self.check()
        with self.assertRaisesRegex(support.TeamError, "out of stock"):
            support.change_cart("scott", "add", B, 1)

    async def test_no_more_than_is_left(self):
        from app.agent.tools import run_tool
        from app.channels import support
        from app.store import cart_store
        self.check()
        name = shop.BY_ID[A]["name"]
        shown = {p["id"]: p["stock"] for p in self.http.get("/data").json()["catalog"]}
        self.assertEqual((shown[A]["left"], "left" in shown[B]), (5, False))  # B is sold out
        cart = [{"id": A, "qty": 4}]
        r = run_tool("add_to_cart", {"items": [{"id": A, "qty": 2}]}, cart, lambda e: None)  # with what's already there
        self.assertTrue(r.is_error)
        self.assertIn(f"Only 5 of {name} left.", r.content)
        self.assertEqual(cart, [{"id": A, "qty": 4}])
        self.assertFalse(run_tool("add_to_cart", {"items": [{"id": A, "qty": 1}]}, cart, lambda e: None).is_error)
        support.change_cart("scott", "add", A, 5)
        with self.assertRaisesRegex(support.TeamError, "Only 5"):
            support.change_cart("scott", "add", A, 1)
        self.assertEqual(cart_store.lines("scott"), [{"id": A, "qty": 5}])
        with self.assertRaisesRegex(ordering.Refused, "Only 5"):
            await self.order((A, 6))
        self.menu.products = [listed(A, 400)]
        self.check()
        self.assertEqual(next(p["stock"]["left"] for p in self.http.get("/data").json()["catalog"] if p["id"] == A), 50)  # not the store's whole count
        stock.set_manual(A, "in_stock", "+16025550101")  # by hand there's no count, so nothing to stop at
        self.assertNotIn("left", next(p["stock"] for p in self.http.get("/data").json()["catalog"] if p["id"] == A))

    async def test_sold_out_since(self):
        self.check()
        self.later(service.RECHECK_S + 1)
        self.menu.products[0] = listed(A, 0)
        with self.assertRaisesRegex(ordering.Refused, "is out of stock"):
            await self.order((A, 1))
        self.assertEqual(self.menu.asked[-1]["productsFilter"]["productIds"], [f"m-{A}"])
        self.assertEqual(orders.all_orders(), [])

    async def test_still_there_and_how_many(self):
        self.check()
        self.menu.products[0] = listed(A, 1)
        self.later(service.RECHECK_S + 1)
        with self.assertRaisesRegex(ordering.Refused, "Only 1 of"):
            await self.order((A, 2))
        self.assertTrue((await self.order((A, 1)))["id"])

    async def test_after_a_failed_check_an_order_needs_a_fresh_answer(self):
        self.check()
        self.later(3600)
        self.menu.fail = 500
        self.check()
        self.assertEqual(self.is_(A)[0], "in_stock")  # still shown
        with self.assertRaisesRegex(ordering.Refused, "is out of stock"):
            await self.order((A, 1))
        self.assertEqual(orders.all_orders(), [])
        self.menu.fail, self.menu.products[0] = None, listed(A, 0)  # the site is back, and it sold out meanwhile
        kv.change(service.MENU, lambda m: {k: v for k, v in m.items() if k != "unsure"})
        with self.assertRaisesRegex(ordering.Refused, "is out of stock"):
            await self.order((A, 1))
        self.menu.products[0] = listed(A, 3)
        self.later(service.RECHECK_S), kv.change(service.MENU, lambda m: {**m, "items": {k: {**i, "at": 0, "qty": 5} for k, i in m["items"].items()}})
        n = len(self.menu.asked)
        self.assertTrue(await self.order((A, 1)))
        self.assertEqual(len(self.menu.asked), n + 1)  # it did ask

    async def test_a_recheck_that_fails_refuses(self):
        self.check()
        self.later(service.RECHECK_S + 1)
        for how in ({"fail": 500}, {"fail": None, "body": b"nope"}):
            for k, v in how.items():
                setattr(self.menu, k, v)
            with self.assertRaisesRegex(ordering.Refused, "is out of stock"):
                await self.order((A, 1))
        self.menu.body = None
        with mock.patch.object(SF, "_page", lambda s, p, refs: (self.menu.products, 1, 2)):  # it ignored which products were asked for
            with self.assertRaisesRegex(ordering.Refused, "is out of stock"):
                await self.order((A, 1))
        self.assertEqual(orders.all_orders(), [])
