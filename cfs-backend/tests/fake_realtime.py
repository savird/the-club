"""A stand-in for Supabase Realtime on this machine: joins, heartbeats and broadcasts, as the real one answered them on
the dev project. For tests, and for trying the site locally:  .venv/bin/python -m tests.fake_realtime 8265"""
import json
import sys
import threading
import time

import uvicorn
from fastapi import FastAPI, Request, Response, WebSocket, WebSocketDisconnect

from tests.pg import free_port

SECRET, PUBLIC = "sb_secret_test", "sb_publishable_test"


class Realtime:
    def __init__(self, port: int | None = None):
        self.port = port or free_port()
        self.url = f"http://127.0.0.1:{self.port}"
        self.sent: list[dict] = []
        self.joined: list[tuple[WebSocket, str]] = []
        app = FastAPI()

        @app.post("/realtime/v1/api/broadcast")
        async def send(request: Request):
            if request.headers.get("apikey") not in (SECRET, PUBLIC):
                return Response(status_code=401)
            for m in (await request.json())["messages"]:
                self.sent.append(m)
                for ws, topic in list(self.joined):
                    if topic == f"realtime:{m['topic']}":
                        await ws.send_json({"ref": None, "event": "broadcast", "topic": topic, "payload": {"event": m["event"], "payload": m["payload"], "type": "broadcast"}})
            return Response(status_code=202)

        @app.websocket("/realtime/v1/websocket")
        async def join(ws: WebSocket, apikey: str = "", vsn: str = "1.0.0"):
            if apikey != PUBLIC:
                return await ws.close()
            await ws.accept()
            try:
                while True:
                    m = await ws.receive_json()
                    if isinstance(m, list):  # version 2 of the protocol, which the browser library uses
                        m = dict(zip(("join_ref", "ref", "topic", "event", "payload"), m))
                    if m["event"] == "phx_join":
                        self.joined.append((_Two(ws, m["join_ref"]) if vsn[0] == "2" else ws, m["topic"]))
                    reply = {"ref": m["ref"], "event": "phx_reply", "topic": m["topic"], "payload": {"status": "ok", "response": {"postgres_changes": []}}}
                    await (_Two(ws, m.get("join_ref")) if vsn[0] == "2" else ws).send_json(reply)
            except (WebSocketDisconnect, RuntimeError):
                self.joined[:] = [(w, t) for w, t in self.joined if getattr(w, "ws", w) is not ws]

        self.server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=self.port, log_level="error"))

    def start(self):
        self.thread = threading.Thread(target=self.server.run, daemon=True)
        self.thread.start()
        while not self.server.started:
            time.sleep(0.01)
        return self

    def stop(self):
        self.server.should_exit = self.server.force_exit = True
        self.thread.join(5)


class _Two:
    def __init__(self, ws, join_ref):
        self.ws, self.join_ref = ws, join_ref

    async def send_json(self, m):
        await self.ws.send_text(json.dumps([self.join_ref, m["ref"], m["topic"], m["event"], m["payload"]]))


if __name__ == "__main__":
    Realtime(int(sys.argv[1])).server.run()
