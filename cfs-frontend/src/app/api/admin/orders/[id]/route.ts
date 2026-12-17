// The team moves a delivery along (confirmed → packed → out → delivered, or canceled) and assigns
// its driver. The backend saves it and has Nora text the member about each step (unless the team
// turns that off for this change); the member's tracking page follows within a couple of seconds.
import { denied, isAdmin } from "@/lib/admin/auth";
import { agentProxy } from "@/lib/agent/upstream";

export const runtime = "nodejs";

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isAdmin(req)) return denied();
  return agentProxy(`/admin/orders/${encodeURIComponent((await params).id)}`, { method: "PATCH", body: await req.text() });
}
