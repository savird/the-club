"""Rating the driver by replying to the "delivered" text. Nothing is sent."""
import asyncio
import unittest
from unittest import mock

from app.channels import delivery, sms_bridge
from app.store import kv, orders
from tests import people

SCOTT = people.PHONES["scott"]


class RatingTexts(unittest.TestCase):
    def setUp(self):
        assert not kv.SHARED and sms_bridge.DRY_RUN
        people.fresh()
        people.add()
        sms_bridge.reset()
        self.chat = []  # what reached Val instead of being saved as a rating

        async def reply(_handle, text):
            self.chat.append(text)
        for p in (mock.patch.object(sms_bridge, "_reply", reply), mock.patch.object(sms_bridge, "TYPING_SECONDS", 0)):
            p.start()
            self.addCleanup(p.stop)

    def delivered(self, member="scott"):
        o = orders.add({"member": member, "lines": [], "status": "confirmed"})
        asyncio.run(delivery.move(o["id"], status="delivered", driver={"id": "d1", "name": "Jordan Castillo"}, set_driver=True))
        return o["id"]

    def text(self, *texts, handle=SCOTT):
        asyncio.run(sms_bridge._handle(handle, list(texts)))
        return sms_bridge.state["outbox"][-1]["text"]

    def test_the_text_asks_once(self):
        self.delivered()
        sent = [m["text"] for m in sms_bridge.state["outbox"]]
        self.assertEqual(len(sent), 1)
        self.assertIn("How did Jordan do? Reply with a number from 1 to 5 stars", sent[0])

    def test_a_number_is_saved(self):
        oid = self.delivered()
        self.assertEqual(self.text("4"), "Thank you! I saved 4 out of 5 for Jordan.")
        r = orders.get(oid)["rating"]
        self.assertEqual((r["stars"], r["comment"], r["driver"]), (4, "", "d1"))
        self.text("2")  # answered already: this one is for Val
        self.assertEqual((orders.get(oid)["rating"]["stars"], self.chat), (4, ["2"]))

    def test_words_and_comment(self):
        for said, want in {"5 stars, super fast!": (5, "super fast!"), "3/5": (3, ""), "Five": (5, ""), "⭐⭐⭐⭐": (4, ""), "1 star": (1, ""), "4 out of 5": (4, "")}.items():
            with self.subTest(said=said):
                oid = self.delivered()
                self.text(said)
                r = orders.get(oid)["rating"]
                self.assertEqual((r["stars"], r["comment"]), want)

    def test_other_texts_go_to_val(self):
        oid = self.delivered()
        for said in ("thanks!", "6", "0", "2 of those vapes please", "5/10", "12", "10 stars"):
            self.text(said)
        self.assertEqual(len(self.chat), 7)
        self.assertIsNone(orders.get(oid).get("rating"))

    def test_a_number_later_in_a_chat_is_not_a_rating(self):
        oid = self.delivered()
        self.text("what gummies do you have?")
        self.text("2")  # the second one Val listed
        self.assertEqual((orders.get(oid).get("rating"), self.chat[-1]), (None, "2"))
        self.text("4 stars")  # plainly a rating
        self.assertEqual(orders.get(oid)["rating"]["stars"], 4)

    def test_thanks_then_a_number(self):
        oid = self.delivered()
        self.text("Thank you!")
        self.text("5")
        self.assertEqual(orders.get(oid)["rating"]["stars"], 5)

    def test_rated_on_the_site_first(self):
        oid = self.delivered()
        orders.set_rating(oid, {"stars": 5, "comment": "", "driver": "d1"})
        self.assertIn("already rated this delivery 5 out of 5", self.text("1"))
        self.assertEqual(orders.get(oid)["rating"]["stars"], 5)

    def test_someone_else_cannot_rate_it(self):
        oid = self.delivered()
        self.text("1", handle=people.PHONES["idris"])
        self.assertIsNone(orders.get(oid).get("rating"))


if __name__ == "__main__":
    unittest.main()
