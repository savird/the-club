"""Alerts to the web driver page: who is told, what a push carries (nothing), and what the page is told when it asks."""
import asyncio
import base64
import json
from unittest import mock

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature

from app.channels import delivery, driver_push
from app.store import kv, messages, orders
from tests import people
from tests.test_admin_access import api
from tests.test_driver_login import Drivers

A, B = "https://fcm.googleapis.com/fcm/send/phone-a", "https://web.push.apple.com/phone-b"


def unb64(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


class Alerts(Drivers):
    def setUp(self):
        super().setUp()
        self.did = self.add().json()["driver"]["id"]
        self.me = self.signed_in()
        self.sent: list[tuple[str, str]] = []
        self.answer = 201
        p = mock.patch.object(driver_push, "_post", lambda address, auth: self.sent.append((address, auth)) or self.answer)
        p.start()
        self.addCleanup(p.stop)

    def on(self, address=A, did=None, h=None):
        return api.post(f"/driver/{did or self.did}/alerts", headers=h or self.me, json={"address": address})

    def told(self, address=A, h=None):
        return api.post("/driver/alerts", headers=h or self.me, json={"address": address}).json()["alerts"]

    def paid(self, **kw):
        o = self.order(**kw)
        asyncio.run(delivery.dispatch(orders.get(o["id"])))
        return o

    def test_a_new_order_reaches_an_online_driver_once(self):
        self.assertEqual(self.on().status_code, 200)
        o = self.paid(address_line=people.HOME["scott"], address_at=people.AT["scott"], slot="6:00 – 8:00 PM")
        self.assertEqual([a for a, _ in self.sent], [A])
        said = self.told()
        self.assertEqual(said[0]["id"], f"offer-{o['id']}")
        self.assertIn("deliver by 8:00 PM", said[0]["body"])
        self.assertNotIn("Ocotillo", json.dumps(said))
        self.assertEqual(self.told(), [])

    def test_offline_or_on_a_delivery_hears_nothing(self):
        self.paid()
        self.assertEqual(self.sent, [])
        self.on()
        api.post(f"/driver/{self.did}/offline", headers=self.me)
        self.paid()
        self.assertEqual(self.sent, [])
        mine = self.order()
        self.assign(mine["id"], self.did)
        self.on()
        self.sent.clear()
        self.paid()
        self.assertEqual(self.sent, [])

    def test_an_unpaid_order_isnt_offered(self):
        self.on()
        self.paid(payment={"status": "awaiting"})
        self.assertEqual(self.sent, [])

    def test_the_words_are_true_when_read(self):
        self.on()
        o = self.paid()
        self.assign(o["id"], "d1")
        self.assertEqual(self.told()[0]["title"], "That order was taken")

    def test_given_taken_off_and_canceled(self):
        self.on()
        o = self.order()
        self.assign(o["id"], self.did)
        self.assertEqual([a["title"] for a in self.told()], ["New order from the team"])
        self.assign(o["id"], "d1")
        self.assertIn("taken off you", self.told()[0]["title"])
        self.assign(o["id"], self.did)
        self.told()
        api.patch(f"/admin/orders/{o['id']}", headers=self.h, json={"status": "canceled"})
        self.assertIn("was canceled", self.told()[0]["title"])

    def test_giving_an_order_back_offers_it_to_the_others(self):
        other = self.add(username="mo.b", name="Mo Brandt", phone="602-555-0166").json()["driver"]["id"]
        them = self.signed_in(username="mo.b")
        self.on(), self.on(B, other, them)
        o = self.order()
        self.assertEqual(api.post(f"/driver/{self.did}/orders/{o['id']}", headers=self.me, json={"action": "accept"}).status_code, 200)
        self.sent.clear()
        api.post(f"/driver/{self.did}/orders/{o['id']}", headers=self.me, json={"action": "drop"})
        self.assertEqual([a for a, _ in self.sent], [B])

    def test_a_message_unless_its_on_screen(self):
        self.on()
        o = self.order()
        self.assign(o["id"], self.did)
        self.told(), self.sent.clear()
        send = lambda text: api.post(f"/orders/{o['id']}/messages?k={orders.get(o['id'])['key']}", json={"text": text})  # noqa: E731
        self.assertEqual(send("Gate code is 4412").status_code, 200)
        self.assertEqual(len(self.sent), 1)
        self.assertEqual(self.told()[0]["body"], "Gate code is 4412")
        messages.read(o["id"], "driver")
        send("Thanks")
        self.assertEqual(len(self.sent), 1)

    def test_only_push_services_are_called(self):
        for bad in ("http://fcm.googleapis.com/x", "https://example.com/x", "https://fcm.googleapis.com.example.com/x", "https://evilpush.apple.com/x",
                    "https://fcm.googleapis.com:8443/x", "https://a@fcm.googleapis.com/x", "https://127.0.0.1/x", "https://[x"):
            self.assertEqual(self.on(bad).status_code, 400, bad)
        self.assertEqual(self.on(B).status_code, 200)

    def test_only_for_the_driver_themself(self):
        self.assertEqual(self.on(did="d1").status_code, 403)
        self.assertEqual(api.post(f"/driver/{self.did}/alerts", json={"address": A}).status_code, 401)
        self.assertEqual(api.post("/driver/alerts", json={"address": A}).status_code, 401)
        self.assertEqual(api.get("/driver/alerts/key").status_code, 401)

    def test_a_dead_phone_is_dropped_and_nothing_breaks(self):
        self.on()
        self.answer = 410
        self.paid()
        self.assertEqual(kv.fetch(driver_push.OF + self.did)["phones"], {})
        self.on()
        with mock.patch.object(driver_push, "_post", side_effect=OSError("down")):
            self.assertEqual(self.paid()["status"], "confirmed")

    def test_the_signature_is_vals(self):
        key = api.get("/driver/alerts/key", headers=self.me).json()["key"]
        self.on(B)
        self.paid()
        token, k = self.sent[0][1].removeprefix("vapid t=").split(", k=")
        head, body, sig = token.split(".")
        self.assertEqual(k, key)
        self.assertEqual(json.loads(unb64(body))["aud"], "https://web.push.apple.com")
        raw = unb64(sig)
        ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), unb64(key)).verify(
            encode_dss_signature(int.from_bytes(raw[:32], "big"), int.from_bytes(raw[32:], "big")), f"{head}.{body}".encode(), ec.ECDSA(hashes.SHA256()))


del Drivers  # its own tests run in test_driver_login.py
