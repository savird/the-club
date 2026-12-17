// An order's delivery status (confirmed, packed, out, delivered) and driver, as the team sets them.
import { agentFetch } from "@/lib/agent/upstream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const r = await agentFetch(`/orders/${encodeURIComponent((await params).id)}`, { cache: "no-store" });
    return new Response(r.body, { status: r.status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ message: "The concierge service isn't running." }, { status: 502 });
  }
}
