// The phone service's reports on a call (ringing, picked up, ended), passed on to the backend.
import { agentFetch } from "@/lib/agent/upstream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  await agentFetch(`/calls/report${new URL(req.url).search}`, { method: "POST", body: await req.text() }).catch(() => null);
  return new Response(null, { status: 204 });
}
