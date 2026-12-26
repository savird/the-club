"""What Val texts about an order. Nothing is sent."""
import unittest

from app.channels.sms_bridge import _order_text


class OrderTexts(unittest.TestCase):
    def test_canceled_only_says_not_charged_when_that_is_known(self):
        for payment, claims in [({"status": "awaiting"}, True), ({"status": "returned"}, True),
                                ({"status": "authorized"}, False), ({"status": "settled"}, False), (None, False)]:
            with self.subTest(payment=payment):
                text = _order_text({"id": "CL-1", **({"payment": payment} if payment else {})}, "canceled", "Sam")
                self.assertEqual("haven't been charged" in text, claims)


if __name__ == "__main__":
    unittest.main()
