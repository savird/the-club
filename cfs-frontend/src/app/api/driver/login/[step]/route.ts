// The iOS driver app's sign-in: "code" has Val text a one-time code to an approved driver number,
// "verify" trades it for a session cookie. The backend decides both.
import { agentFetch, agentProxy, callerHeaders } from "@/lib/agent/upstream";
import { setDriver } from "@/lib/driver/session";

export const runtime = "nodejs";

export async function POST(req: Request, { params }: { params: Promise<{ step: string }> }) {
  const { step } = await params;
  const body = await req.text();
  if (step === "code") return agentProxy("/driver/login/code", { method: "POST", headers: callerHeaders(req), body });
  if (step !== "verify") return Response.json({ message: "Unknown step." }, { status: 404 });
  try {
    const r = await agentFetch("/driver/login/verify", { method: "POST", headers: { "Content-Type": "application/json" }, body });
    const d = await r.json();
    if (!r.ok) return Response.json({ message: d.message ?? "That code didn't work." }, { status: r.status });
    return Response.json({ ok: true }, { headers: { "Set-Cookie": setDriver(d.token) } });
  } catch {
    return Response.json({ message: "Couldn't reach the backend. Is it running?" }, { status: 502 });
  }
}
