"""The delivery, end to end, on made-up orders held in memory. Nothing is texted, charged or stored.

    cd cfs-backend && .venv/bin/python -m tests.test_delivery

The shared command (python -m unittest discover -s tests -t .) runs these too.
"""
import json
import os
import unittest

# Before anything of ours loads: no shared store, no Onfleet, texts are only recorded.
for k in ("POSTGRES_URL", "SUPABASE_SECRET_KEY", "ONFLEET_API_KEY", "NORA_AGENT_SECRET"):
    os.environ[k] = ""
os.environ["NORA_SMS_DRY_RUN"] = "1"

from fastapi.testclient import TestClient  # noqa: E402

from app.agent import shop  # noqa: E402
from app.channels import onfleet, sms_bridge  # noqa: E402
from app.main import app  # noqa: E402
from app.store import cart_store, kv, orders  # noqa: E402
from tests import people  # noqa: E402

assert not kv.SHARED and not onfleet.ENABLED and sms_bridge.DRY_RUN, "refusing to run against anything live"

c = TestClient(app)
ID_OK = {"valid_id": True, "age_21": True, "name_match": True, "dob": "1990-01-01"}
LINES = [{"id": "vap-003", "qty": 1}, {"id": "edb-003", "qty": 1}]
BANK = {"routing": "021000021", "account": "000123456789"}  # a made-up account


def place(member="scott", paid=True) -> str:
    r = c.post("/orders", headers=people.session(member), json={"slot": "11am - 1pm", "address_line": people.HOME[member], "lines": LINES, "tip": 5})
    r.raise_for_status()
    oid = r.json()["id"]
    if paid:
        sid = c.post("/ezepay/sessions", headers=people.session(member), json={"order_id": oid}).json()["id"]
        c.post(f"/ezepay/sessions/{sid}/authorize", json={"agree": True, "account": BANK}).raise_for_status()
    return oid


def signed_in(did="d1"):
    return people.driver(did)


def step(did, oid, action, want=200, **kw):
    r = c.post(f"/driver/{did}/orders/{oid}", headers=signed_in(did), json={"action": action, **kw})
    assert r.status_code == want, (action, r.status_code, r.text)
    return r.json()


def track(oid):
    """The order as the member who placed it sees it."""
    return c.get(f"/orders/{oid}", headers=people.session(orders.get(oid)["member"])).json()


def texts():
    return [m["text"] for m in sms_bridge.state["outbox"]]


def test_full_delivery():
    before = len(texts())
    oid = place()
    assert track(oid)["status"] == "confirmed" and track(oid)["driver"] is None
    offer = next(o for o in c.get("/driver/d1/board", headers=signed_in()).json()["offers"] if o["id"] == oid)
    assert offer["units"] == 2 and offer["customer_full"] == "Scott T." and offer["location"] is None  # not theirs yet: the area only
    assert offer["address_line"] == "Phoenix, AZ 85018" and "Ocotillo" not in str(offer)

    step("d1", oid, "picked_up", 409)  # not this driver's yet
    mine = step("d1", oid, "accept")["order"]
    assert mine["customer_full"] == "Scott Tester" and "Ocotillo" in mine["address_line"] and mine["location"]
    step("d2", oid, "accept", 409)
    t = track(oid)
    assert t["driver"]["name"] and t["driver"]["vehicle"] and t["driver"]["plate"] and t["driver_at"] and t["status"] == "confirmed"

    for early in ("picked_up", "arrived", "undeliverable"):
        step("d1", oid, early, 409, reason="refused")
    step("d1", oid, "delivered", 409, id_check=ID_OK)
    assert len(texts()) == before, "nothing is texted for confirmed or driver assigned"
    step("d1", oid, "at_store")
    step("d2", oid, "picked_up", 409)
    step("d1", oid, "picked_up")
    t = track(oid)
    assert t["status"] == "out" and t["eta"] and t["trip_report"] is None
    step("d1", oid, "delivered", 409, id_check=ID_OK)  # not at the door yet
    step("d1", oid, "drop", 409)
    assert c.post(f"/orders/{oid}/rating", headers=people.session("scott"), json={"stars": 5}).status_code == 409
    step("d1", oid, "arrived")
    step("d1", oid, "delivered", 400, id_check={**ID_OK, "name_match": False})
    assert track(oid)["status"] == "out"
    step("d1", oid, "delivered", id_check=ID_OK)
    t = track(oid)
    assert t["status"] == "delivered" and t["trip_report"]["outcome"] == "delivered"
    assert [h["status"] for h in t["history"]] == ["confirmed", "packed", "out", "delivered"]

    sent = texts()[before:]
    assert len(sent) == 2 and "out for delivery" in sent[0] and t["driver"]["name"] in sent[0] and t["driver"]["plate"] in sent[0] and "delivered" in sent[1], sent

    step("d1", oid, "delivered", id_check=ID_OK)  # sent twice: same answer, nothing new
    for late in ("at_store", "picked_up", "arrived"):
        step("d1", oid, late, 409)
    step("d1", oid, "undeliverable", 409, reason="refused")
    assert track(oid)["status"] == "delivered" and len(texts()) == before + 2


def test_driver_location():
    """The driver's spot moves the ETA, is never shown to the member, and is forgotten when they go offline."""
    from app.api import driver
    oid = place()
    for a in ("accept", "at_store", "picked_up"):
        step("d1", oid, a)
    planned = track(oid)["eta"]
    lng, lat = (x + 0.00037 for x in orders.get(oid)["address_at"])  # beside the address, which the member's page has
    assert c.post("/driver/d1/location", headers=signed_in(), json={"lat": lat, "lng": lng, "accuracy": 8}).json() == {"ok": True}
    t = track(oid)
    assert t["eta"] == 2 < planned, (t["eta"], planned)  # at the address already
    assert "'lat'" not in str(t) and str(lat) not in str(t) and str(lng) not in str(t), "the member's page must not carry the driver's spot"
    c.post("/driver/d1/location", headers=signed_in(), json={"lat": 33.60, "lng": -112.30})  # the wrong way: longer than planned
    assert track(oid)["eta"] > planned
    c.post("/driver/d2/location", headers=signed_in("d2"), json={"lat": lat, "lng": lng})  # another driver's spot changes nothing
    assert track(oid)["eta"] > planned
    other = place("idris")
    for a in ("accept", "at_store", "picked_up"):
        step("d1", other, a)
    assert track(oid)["eta"] is None and track(other)["eta"] is None  # two on the road: no hint of the other stop
    orders.update(other, status="canceled")
    kv.put(driver._spot_key("d1"), {"lat": lat, "lng": lng, "at": driver.time.time() - driver.SPOT_FRESH_S - 1})
    assert track(oid)["eta"] == planned  # an old spot isn't used
    c.post("/driver/d1/location", headers=signed_in(), json={"lat": lat, "lng": lng})
    c.post("/driver/d1/offline", headers=signed_in(), json={}).raise_for_status()
    assert driver._here("d1") is None and track(oid)["eta"] == planned
    assert c.post("/driver/d1/location", headers=signed_in(), json={"lat": 91, "lng": 0}).status_code == 422
    assert c.post("/driver/nobody/location", headers=signed_in(), json={"lat": 1, "lng": 1}).status_code == 403

    before = c.get("/driver/d1/board", headers=signed_in()).json()["week"]
    step("d1", oid, "arrived")
    step("d1", oid, "delivered", id_check=ID_OK)
    b = c.get("/driver/d1/board", headers=signed_in()).json()
    pay = next(o for o in b["done"] if o["id"] == oid)["pay"]["total"]
    assert len(b["week"]) == 7 and b["week"][-1]["deliveries"] == before[-1]["deliveries"] + 1
    assert abs(b["week"][-1]["total"] - before[-1]["total"] - pay) < 0.01 and b["week"][:-1] == before[:-1]


def test_rating():
    oid = place()
    for a in ("accept", "at_store", "picked_up", "arrived"):
        step("d1", oid, a)
    step("d1", oid, "delivered", id_check=ID_OK)
    url = f"/orders/{oid}/rating?k={orders.get(oid)['key']}"
    assert c.post(f"/orders/{oid}/rating", json={"stars": 5}).status_code == 404  # a stranger
    assert c.post(url, json={"stars": 0}).status_code == 422 and c.post(url, json={"stars": 6}).status_code == 422
    assert c.post(url, json={"stars": 4, "comment": " On time "}).json()["rating"] == {"stars": 4, "comment": "On time"}
    assert c.post(url, json={"stars": 1}).status_code == 409
    assert track(oid)["rating"]["stars"] == 4
    assert c.post("/orders/VL-1/rating", json={"stars": 4}).status_code == 404


def test_bag_after_delivery():
    """What was bought leaves the bag; what was added since stays; an order already taken out changes nothing."""
    def deliver(oid):
        for a in ("accept", "at_store", "picked_up", "arrived"):
            step("d4", oid, a)
        step("d4", oid, "delivered", id_check=ID_OK)

    bag = lambda: cart_store.lines("simit")  # noqa: E731
    oid = place("simit", paid=False)
    cart_store.replace("simit", LINES, "web")
    orders.set_payment(oid, {"status": "authorized"})  # paid without passing the bag code: delivery is the safety net
    deliver(oid)
    assert bag() == [], bag()

    oid = place("simit", paid=False)
    cart_store.replace("simit", [*LINES, {"id": "flw-001", "qty": 1}], "web")
    orders.set_payment(oid, {"status": "authorized"})
    deliver(oid)
    assert bag() == [{"id": "flw-001", "qty": 1}], bag()

    cart_store.replace("simit", LINES, "web")
    oid = place("simit", paid=False)
    cart_store.order_placed("simit", {"id": oid}, "admin")
    orders.set_payment(oid, {"status": "authorized"})
    cart_store.replace("simit", [LINES[0]], "web")  # wants one more of the same
    deliver(oid)
    assert bag() == [LINES[0]], bag()


def test_multi_stop():
    """One driver, two orders on the road: loaded together. Each member sees only their own."""
    a = place("scott")
    b = place("idris")
    signed_in("d3")
    for oid in (a, b):
        c.patch(f"/admin/orders/{oid}", json={"driver": "d3"}).raise_for_status()
    active = lambda: [o["id"] for o in c.get("/driver/d3/board", headers=signed_in("d3")).json()["active"]]  # noqa: E731
    assert active() == [a, b]  # a is nearer the store now, so it goes out first
    step("d3", a, "at_store")
    step("d3", a, "picked_up")
    assert active() == [b, a] and track(a)["eta"]  # still at Val: the other bag for this window goes out too
    step("d3", b, "at_store")
    step("d3", b, "picked_up")
    for mine, other, words in ((a, b, ("Mesquite", "idris", "Idris")), (b, a, ("Ocotillo", "scott", "Scott"))):
        raw = json.dumps(track(mine))
        assert other not in raw and not any(w in raw for w in words), raw
        assert track(mine)["eta"] is None
    step("d3", a, "arrived")
    assert active()[0] == a
    step("d3", a, "delivered", id_check=ID_OK)
    assert track(b)["status"] == "out" and track(b)["eta"]
    assert b not in json.dumps(track(a)) and "Mesquite" not in json.dumps(track(a))  # the filed report too


def test_free_order():
    """A promo code made it free: no payment to wait for, and the same delivery."""
    cart_store.replace("scott", LINES, "web")
    r = c.post("/orders", headers=people.session("scott"), json={"address_line": people.HOME["scott"], "slot": "11am - 1pm", "lines": LINES, "promo": "PILOT"}).json()
    oid, t = r["id"], track(r["id"])
    assert r["total"] == 0 and t["payment"] is None and t["promo"] == "PILOT"
    for a in ("accept", "at_store", "picked_up", "arrived"):
        step("d5", oid, a)
    step("d5", oid, "delivered", id_check=ID_OK)
    assert track(oid)["status"] == "delivered" and cart_store.lines("scott") == []
    assert c.post(f"/orders/{oid}/rating", headers=people.session("scott"), json={"stars": 5}).status_code == 200


def test_guards():
    unpaid = place(paid=False)
    step("d1", unpaid, "accept", 409)
    oid = place()
    c.patch(f"/admin/orders/{oid}", json={"status": "packed"}).raise_for_status()
    assert c.patch(f"/admin/orders/{oid}", json={"status": "out"}).status_code == 409  # no driver to name
    step("d2", oid, "accept")
    step("d2", oid, "at_store")
    pid = track(oid)["payment"]["id"]
    c.post(f"/admin/payments/{pid}", json={"action": "return"}).raise_for_status()
    step("d2", oid, "picked_up", 409)
    n = len(texts())
    back = place()
    for a in ("accept", "at_store", "picked_up", "arrived"):
        step("d2", back, a)
    step("d2", back, "undeliverable", reason="no_answer")
    step("d2", back, "undeliverable", reason="no_answer")
    assert track(back)["status"] == "canceled" and "canceled" in texts()[-1] and len(texts()) == n + 2


def _start():
    """A clean store, a signed-in owner (a made-up number from tests/__init__.py), and the mock bank on."""
    people.fresh(), people.add()
    shop.SETTINGS["payments"]["bank_connected"] = True  # so the paid path can be tested too (the mock eZePay)
    owner = "6025550101"
    request = c.post("/admin/auth/code", json={"phone": owner}).json()["request"]
    code = next(m["text"] for m in reversed(sms_bridge.state["outbox"]) if m["to"] == f"+1{owner}")[:6]
    c.headers["x-admin-session"] = c.post("/admin/auth/verify", json={"phone": owner, "request": request, "code": code}).json()["token"]


def _stop():
    shop.SETTINGS["payments"]["bank_connected"] = False  # other tests expect the real setting


def load_tests(_loader, _tests, _pattern):
    return unittest.TestSuite(unittest.FunctionTestCase(fn, _start, _stop, name) for name, fn in globals().items() if name.startswith("test_"))


class Window(unittest.TestCase):
    def test_val_only_offers_the_one_window(self):
        from app.agent import tools
        cart = [{"id": "edb-003", "qty": 1}]
        sent = []
        for phone in (False, True):
            for ask in ({"delivery_day": "Tomorrow"}, {"delivery_window": "7:00–8:00 PM"}):
                r = tools.run_tool("go_to_checkout", ask, cart, sent.append, member=True, phone=phone, member_id="scott")
                self.assertTrue(r.is_error)
                self.assertIn("Windows are Today: 11am - 1pm.", r.content)
        self.assertEqual(sent, [])
        self.assertFalse(tools.run_tool("go_to_checkout", {"delivery_window": "11am - 1pm"}, cart, sent.append, member=True, member_id="scott").is_error)
        self.assertEqual((sent[-1]["day"], sent[-1]["window"]), ("Today", "11am - 1pm"))


if __name__ == "__main__":
    unittest.main()
