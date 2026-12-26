// Mark a call handled (or reopen it). The call log lives in the backend.
import { refuseUnless } from "@/lib/admin/session";
import { agentProxy } from "@/lib/agent/upstream";

export const runtime = "nodejs";

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const refused = await refuseUnless(req, "calls.handle");
  if (refused) return refused;
  const { resolved } = (await req.json().catch(() => ({}))) as { resolved?: boolean };
  return agentProxy(`/calls/${encodeURIComponent((await params).id)}`, { method: "PATCH", body: JSON.stringify({ resolved: !!resolved }) });
}
