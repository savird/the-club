// "Speak to someone": rings the shopper's own phone and, when they answer, someone from the team.
// A signed-in member is called on the number in their profile; a guest types the number to call.
// The backend places the call, limits how often, and keeps the log (cfs-backend/app/channels/rep_call.py).
//   POST            place the call: { ok, message, call, status }
//   GET ?call=<id>  how that call is going, so the page only says "connected" once it is
import { agentProxy } from "@/lib/agent/upstream";
import { memberProxy } from "@/lib/member/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  return memberProxy(req, "/calls/place", { method: "POST", body: await req.text() });
}

export async function GET(req: Request) {
  const call = new URL(req.url).searchParams.get("call") ?? "";
  return agentProxy(`/calls/${encodeURIComponent(call)}/status`);
}
