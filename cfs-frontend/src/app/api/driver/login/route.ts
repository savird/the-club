// The iOS driver app's sign-in: the username and password staff gave the driver, for a session cookie.
import { agentFetch, callerHeaders } from "@/lib/agent/upstream";
import { setDriver } from "@/lib/driver/session";

export const runtime = "nodejs";

export async function POST(req: Request) {
  try {
    const r = await agentFetch("/driver/login", { method: "POST", cache: "no-store", headers: { ...callerHeaders(req), "Content-Type": "application/json" }, body: await req.text() });
    const d = await r.json();
    if (!r.ok) return Response.json({ message: typeof d.message === "string" ? d.message : "Enter your username and password." }, { status: r.status });
    return Response.json({ ok: true }, { headers: { "Set-Cookie": setDriver(d.token), "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ message: "Couldn't reach Val just now. Try again in a moment." }, { status: 502 });
  }
}
