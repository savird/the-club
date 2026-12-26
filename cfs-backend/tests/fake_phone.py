"""A stand-in for Telnyx and Twilio, so calls can be tested without ringing anyone.

It takes the same "place a call" request, then acts out both phones, reading the instructions the
app gives it and reporting back just as the real service does. Tell it how people behave with
POST /behave {"caller": "answers|ignores|hangs_up", "rep": "accepts|voicemail|ignores|waits", "refuse": false}.
"voicemail" means the representative's phone is answered but nobody presses 1; "waits" lets it ring
until the next /behave.

    .venv/bin/python -m tests.fake_phone 8899
Then run the agent with CALL_API_BASE=http://127.0.0.1:8899, CALL_CALLBACK_BASE=<the shop>, and
made-up TELNYX_* (with CALL_PROVIDER=telnyx) or TWILIO_* and REP_CALL_TO values. GET /calls lists
what was dialed and heard.
"""
import json
import sys
import threading
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Callable

PAUSE = 0.05


def _post(url: str, form: dict) -> str:
    with urllib.request.urlopen(urllib.request.Request(url, data=urllib.parse.urlencode(form).encode(), method="POST"), timeout=20) as r:
        return r.read().decode()


class Phone:
    def __init__(self, post: Callable[[str, dict], str] = _post, pause: float = PAUSE):
        self.post, self.pause = post, pause
        self.caller, self.rep, self.refuse = "answers", "accepts", False
        self.calls: list[dict] = []

    def behave(self, caller: str = "answers", rep: str = "accepts", refuse: bool = False) -> None:
        self.caller, self.rep, self.refuse = caller, rep, refuse

    def run(self, to: str, frm: str, xml: str, status_url: str) -> dict:
        """One outbound call, start to finish."""
        call = {"to": to, "from": frm, "rang": [to], "heard": [], "joined": False}
        self.calls.append(call)

        def report(s: str) -> None:
            time.sleep(self.pause)
            self.post(status_url, {"CallStatus": s, "To": to, "From": frm})

        report("initiated")
        report("ringing")
        if self.caller == "ignores":
            report("no-answer")
            return call
        report("in-progress")
        self.follow(call, xml, frm)
        report("completed")
        return call

    def follow(self, call: dict, xml: str, frm: str) -> None:
        """The caller's leg does what the document says."""
        for el in ET.fromstring(xml):
            if el.tag == "Say":
                call["heard"].append(el.text)
            elif el.tag == "Hangup":
                return
            elif el.tag == "Dial":
                number = el.find("Number")
                call["rang"].append(number.text)
                time.sleep(self.pause)
                if self.caller == "hangs_up":
                    return
                while self.rep == "waits":
                    time.sleep(0.1)
                if self.rep != "ignores":
                    call["joined"] = self.screen(self.post(number.get("url"), {"From": frm, "To": number.text}))
                # what a real service sends here for a declined screening isn't documented: say "completed"
                sent = "no-answer" if self.rep == "ignores" else "completed"
                return self.follow(call, self.post(el.get("action"), {"DialCallStatus": sent}), frm)

    def screen(self, xml: str) -> bool:
        """The representative's leg, before the two are joined. True when they are."""
        for el in ET.fromstring(xml):
            if el.tag == "Gather" and self.rep == "accepts":
                return self.screen(self.post(el.get("action"), {"Digits": "1"}))
            if el.tag == "Hangup":
                return False
        return True

    def place(self, path: str, body: bytes, content_type: str) -> dict:
        """What a "create a call" request asks for, in either service's format."""
        if "json" in content_type:
            d = json.loads(body)
            return {"to": d["To"], "frm": d["From"], "xml": d["Texml"], "status_url": d["StatusCallback"]}
        d = dict(urllib.parse.parse_qsl(body.decode()))
        xml = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(d["Url"]).query))["Twiml"]
        return {"to": d["To"], "frm": d["From"], "xml": xml, "status_url": d["StatusCallback"]}


def serve(port: int, phone: Phone) -> ThreadingHTTPServer:
    class H(BaseHTTPRequestHandler):
        def _send(self, code: int, body: object) -> None:
            raw = json.dumps(body).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self) -> None:
            self._send(200, phone.calls)

        def do_POST(self) -> None:
            body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
            if self.path == "/behave":
                phone.behave(**json.loads(body))
                return self._send(200, {"ok": True})
            if phone.refuse:
                return self._send(422, {"message": "refused"})
            threading.Thread(target=phone.run, kwargs=phone.place(self.path, body, self.headers.get("Content-Type", "")), daemon=True).start()
            self._send(201, {"sid": "CAfake"})

        def log_message(self, *_: object) -> None:
            pass

    return ThreadingHTTPServer(("127.0.0.1", port), H)


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8899
    print(f"Fake phone service on http://127.0.0.1:{port}")
    serve(port, Phone(pause=float(sys.argv[2]) if len(sys.argv) > 2 else 1.0)).serve_forever()
