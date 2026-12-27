"""Whole calls, from the request to how they ended, against the stand-in phone service.

    cd cfs-backend && .venv/bin/python -m unittest discover tests

Every number here is made up (555-01xx), nothing is dialed, and carts and calls live in memory.
"""
import base64
import hmac
import os
import time
import unittest
from unittest import mock

FAKE = {
    "CALL_PROVIDER": "telnyx", "TELNYX_API_KEY": "k", "TELNYX_ACCOUNT_SID": "a", "TELNYX_TEXML_APP_ID": "t",
    "TELNYX_FROM_NUMBER": "+16025550100", "REP_CALL_TO": "+16025550199", "CALL_CALLBACK_BASE": "https://shop.test",
    "TWILIO_ACCOUNT_SID": "AC", "TWILIO_AUTH_TOKEN": "t", "TWILIO_FROM_NUMBER": "+16025550101",
}
os.environ.update(FAKE)
for k in ("KV_REST_API_URL", "UPSTASH_REDIS_REST_URL", "KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_TOKEN"):
    os.environ[k] = ""  # set and empty, so a .env.local can't put the shared store back

from fastapi.testclient import TestClient  # noqa: E402

from app.agent.tools import run_tool  # noqa: E402
from app.core import admin_auth  # noqa: E402
from app.main import app  # noqa: E402
from app.store import call_log, kv  # noqa: E402
from tests import people
from tests.fake_phone import Phone  # noqa: E402

assert not kv.SHARED
GUEST, REP, VAL = "+16025550123", "+16025550199", "+16025550100"


class _Ok:
    def __enter__(self): return self
    def __exit__(self, *_): return False


class Calls(unittest.TestCase):
    def setUp(self):
        people.fresh(), people.add("scott")
        self.http = TestClient(app)
        self.phone = Phone(post=self._report, pause=0)
        self.pending: list[dict] = []
        p = mock.patch("app.channels.rep_call.urllib.request.urlopen", self._dial)
        p.start()
        self.addCleanup(p.stop)

    def _dial(self, req, timeout=0):
        if self.phone.refuse:
            raise OSError("refused")
        self.pending.append(self.phone.place(req.full_url, req.data, req.headers.get("Content-type", "")))
        return _Ok()

    def _report(self, url: str, form: dict) -> str:
        """The phone service calling the shop, which passes it to the backend."""
        path, _, q = url.removeprefix("https://shop.test").partition("?")
        to = {"/api/call-rep/texml": "/calls/texml", "/api/call-rep/status": "/calls/report"}[path]
        r = self.http.post(f"{to}?{q}", data=form)
        self.assertLess(r.status_code, 300)
        return r.text

    def staff(self) -> dict:
        """Signed in as the owner tests/__init__.py names."""
        kv.put(admin_auth.SESSION + admin_auth._hash("t"), {"phone": "6025550101", "id": "setting"})
        return {"x-admin-session": "t"}

    def ring(self) -> dict:
        return self.phone.run(**self.pending.pop())

    def ask(self, phone="(602) 555-0123", ip="1.1.1.1", **body):
        return self.http.post("/calls/place", json={"phone": phone, **body}, headers={"x-club-visitor": ip}).json()

    def how(self, r) -> str:
        return self.http.get(f"/calls/{r['call']}/status").json()["status"]

    def test_guest_reaches_a_person(self):
        for provider in ("telnyx", "twilio"):
            with self.subTest(provider), mock.patch.dict(os.environ, CALL_PROVIDER=provider):
                self.setUp()
                r = self.ask()
                self.assertTrue(r["ok"])
                self.assertEqual(self.how(r), "calling")
                self.assertNotIn("connected", r["message"].lower())
                call = self.ring()
                self.assertEqual(call["rang"], [GUEST, REP])  # both phones really rang
                self.assertTrue(call["joined"])
                self.assertEqual(self.how(r), "connected")

    def test_never_connected_unless_someone_pressed_1(self):
        for caller, rep, want in [("answers", "voicemail", "missed"), ("answers", "ignores", "missed"),
                                  ("hangs_up", "accepts", "missed"), ("ignores", "accepts", "unanswered")]:
            with self.subTest(caller=caller, rep=rep):
                self.setUp()
                self.phone.behave(caller, rep)
                r = self.ask()
                call = self.ring()
                self.assertFalse(call["joined"])
                self.assertEqual(self.how(r), want)
                if caller == "answers":
                    self.assertIn("will call you back", call["heard"][-1])
                queued = call_log.get(r["call"])
                self.assertEqual((queued["phone"], queued["resolved"]), (GUEST, False))  # waiting for a call back

    def test_number_is_kept_when_the_call_cant_be_placed(self):
        self.phone.behave(refuse=True)
        r = self.ask()
        self.assertFalse(r["ok"])
        self.assertIn("will call you back", r["message"])
        self.assertEqual((call_log.get(r["call"])["status"], call_log.get(r["call"])["phone"]), ("failed", GUEST))
        self.setUp()
        with mock.patch.dict(os.environ, REP_CALL_TO=""):
            r = self.ask()
            self.assertFalse(r["ok"])
            self.assertEqual(call_log.get(r["call"])["phone"], GUEST)

    def test_team_calls_a_guest_back(self):
        self.phone.behave(rep="ignores")
        r = self.ask()
        self.ring()
        self.phone.behave()
        b = self.http.post("/admin/calls/callback", json={"member": None, "call": r["call"]}, headers=self.staff()).json()
        self.assertTrue(b["ok"])
        self.assertEqual(self.ring()["rang"], [GUEST, REP])
        self.assertTrue(call_log.get(r["call"])["resolved"])
        # and one that fails leaves the original waiting, without a second entry to chase
        self.setUp()
        self.phone.behave(rep="ignores")
        r = self.ask()
        self.ring()
        self.phone.behave(refuse=True)
        self.assertEqual(self.http.post("/admin/calls/callback", json={"call": r["call"]}, headers=self.staff()).status_code, 502)
        self.assertEqual([c["id"] for c in call_log.all_calls() if not c["resolved"]], [r["call"]])

    def test_dialing_vals_number(self):
        for forged in ({"From": GUEST}, {"From": GUEST, "AccountSid": "guess"}):
            self.assertNotIn(REP, self.http.post("/calls/texml", data=forged).text)  # a stranger asking doesn't learn who answers
        self.assertEqual(call_log.all_calls(), [])
        with mock.patch.dict(os.environ, CALL_PROVIDER="twilio"):
            self.assertNotIn(REP, self.http.post("/calls/texml", data={"From": GUEST, "AccountSid": "AC"}).text)
            h = {"x-club-origin": "https://shop.test"}
            h["x-twilio-signature"] = base64.b64encode(hmac.new(b"t", f"https://shop.test/api/call-rep/texmlFrom{GUEST}".encode(), "sha1").digest()).decode()
            self.assertIn(REP, self.http.post("/calls/texml", data={"From": GUEST}, headers=h).text)
        xml = self.http.post("/calls/texml", data={"From": GUEST, "AccountSid": "a"}).text
        call = {"rang": [], "heard": [], "joined": False}
        self.phone.follow(call, xml, VAL)
        self.assertEqual((call["rang"], call["joined"]), ([REP], True))
        self.assertEqual(call_log.all_calls()[0]["status"], "connected")

    def test_reports_need_the_calls_own_key(self):
        r = self.ask()
        self.http.post(f"/calls/texml?step=accept&call={r['call']}&key=wrong", data={"Digits": "1"})
        self.http.post(f"/calls/report?call={r['call']}", data={"CallStatus": "failed"})
        self.assertEqual(self.how(r), "calling")

    def test_double_taps_and_limits(self):
        first = self.ask()
        self.assertEqual(self.ask()["call"], first["call"])
        self.assertEqual(len(self.pending), 1)
        for n in range(4):
            r = self.ask(phone=f"602555011{n}", ip="2.2.2.2")
        self.assertFalse(r["ok"])
        self.assertFalse(self.ask(phone="123")["ok"])

    def test_val_only_says_what_happened(self):
        events: list[dict] = []
        none = run_tool("call_representative", {}, [], events.append)
        self.assertTrue(none.is_error)  # a guest: she asks for the number first
        self.assertEqual((events, self.pending), ([], []))
        out = run_tool("call_representative", {"phone": "602 555 0123"}, [], events.append)
        self.assertIn('"connected": false', out.content)
        cid = events[0]["id"]
        self.ring()
        self.assertIn('"connected": true', run_tool("check_call", {"call_id": cid}, [], events.append).content)
        self.setUp()
        self.phone.behave(refuse=True)
        out = run_tool("call_representative", {"phone": "602 555 0123"}, [], events.append)
        self.assertTrue(out.is_error)
        self.assertIn("No call was placed", out.content)

    def test_a_member_is_only_called_on_their_own_number(self):
        r = self.http.post("/calls/place", json={"phone": "6025550123"}, headers=people.session("scott")).json()
        self.assertTrue(r["ok"])
        self.assertEqual(self.pending[0]["to"], people.PHONES["scott"])

    def test_nobody_can_have_a_member_rung_by_naming_them(self):
        r = self.http.post("/calls/place", json={"member_id": "scott"}).json()
        self.assertFalse(r["ok"])
        self.assertEqual(self.pending, [])

    def test_one_number_is_only_rung_so_often(self):
        rung, t = 0, (time.time() // 86400 + 1) * 86400  # the start of a day, so the count can't reset partway
        for n in range(20):
            with mock.patch.object(time, "time", return_value=t + n * 700):  # past the short limit each time
                rung += self.ask(ip=f"3.3.3.{n}")["ok"]
        self.assertEqual(rung, 8)


if __name__ == "__main__":
    unittest.main()
