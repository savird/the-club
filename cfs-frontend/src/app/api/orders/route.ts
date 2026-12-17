// The website saves a placed order with the agent, so the Club team can deliver it (admin) and the
// member's tracking page can follow its status.
import { agentFetch } from "@/lib/agent/upstream";

export const runtime = "nodejs";

export async function POST(req: Request) {
  try {
    const r = await agentFetch(`/orders`, { method: "POST", headers: { "Content-Type": "application/json" }, body: await req.text() });
    return new Response(r.body, { status: r.status, headers: { "Content-Type": "application/json" } });
  } catch {
    return Response.json({ message: "The concierge service isn't running." }, { status: 502 });
  }
}
