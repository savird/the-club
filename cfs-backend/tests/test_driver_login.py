"""The driver app's sign-in: approved numbers only, with a texted code."""
import os
import re
import unittest
from unittest import mock

from fastapi.testclient import TestClient

from app.channels import sms_bridge
from app.core import codes
from app.main import app
from app.store import kv
from tests import people

DRIVER, STRANGER, OWNER = "(602) 555-0160", "602-555-0199", "602-555-0101"
api = TestClient(app)


class DriverLogin(unittest.TestCase):
    def setUp(self):
        assert not kv.SHARED and sms_bridge.DRY_RUN
        people.fresh()
        sms_bridge.state.update(outbox=[])

    def ask(self, phone):
        return api.post("/driver/login/code", json={"phone": phone}).json()["request"]

    def verify(self, phone, request, code):
        return api.post("/driver/login/verify", json={"phone": phone, "request": request, "code": code})

    def code(self):
        return re.match(r"\d{6}", sms_bridge.state["outbox"][-1]["text"])[0]

    def board(self, token):
        return api.get("/driver/d1/board", headers={"x-driver-session": token}).status_code

    def test_sign_in_and_out(self):
        request = self.ask(DRIVER)
        self.assertEqual(sms_bridge.state["outbox"][-1]["to"], "+16025550160")
        code = self.code()
        token = self.verify(DRIVER, request, code).json()["token"]
        self.assertEqual(self.board(token), 200)
        self.assertEqual(self.verify(DRIVER, request, code).status_code, 401)  # a code works once
        # it opens the driver app, not the dashboard
        self.assertEqual(api.get("/admin/overview", headers={"x-admin-session": token}).status_code, 401)
        api.post("/driver/login/out", headers={"x-driver-session": token})
        self.assertEqual(self.board(token), 401)

    def test_strangers_get_nothing(self):
        for phone in (STRANGER, OWNER):
            self.assertTrue(self.ask(phone))  # the same answer
        self.assertEqual(sms_bridge.state["outbox"], [])
        self.assertEqual(api.post("/driver/login/code", json={"phone": "not a number"}).status_code, 400)
        for path in ("roster", "d1/board"):
            self.assertEqual(api.get(f"/driver/{path}").status_code, 401)
        self.assertEqual(api.post("/driver/d1/orders/x", json={"action": "accept"}).status_code, 401)

    def test_guesses_run_out(self):
        request = self.ask(DRIVER)
        code = self.code()
        wrong = f"{(int(code) + 1) % 10**6:06d}"
        for _ in range(codes.TRIES):
            self.assertEqual(self.verify(DRIVER, request, wrong).status_code, 401)
        self.assertEqual(self.verify(DRIVER, request, code).status_code, 401)

    def test_removed_number_is_signed_out(self):
        request = self.ask(DRIVER)
        token = self.verify(DRIVER, request, self.code()).json()["token"]
        self.assertEqual(self.board(token), 200)
        with mock.patch.dict(os.environ, VAL_DRIVER_PHONES=""):
            self.assertEqual(self.board(token), 401)


if __name__ == "__main__":
    unittest.main()
