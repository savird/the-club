// The member rates their driver after the delivery (stars and an optional comment). The backend
// takes one rating per order, and only once it's delivered.
import { agentProxy } from "@/lib/agent/upstream";

export const runtime = "nodejs";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return agentProxy(`/orders/${encodeURIComponent((await params).id)}/rating`, { method: "POST", body: await req.text() });
}
