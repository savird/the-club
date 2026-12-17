// Mark a call handled (or reopen it). The call log lives in the backend.
import { denied, isAdmin } from "@/lib/admin/auth";
import { agentProxy } from "@/lib/agent/upstream";

export const runtime = "nodejs";

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isAdmin(req)) return denied();
  const { resolved } = (await req.json().catch(() => ({}))) as { resolved?: boolean };
  return agentProxy(`/calls/${encodeURIComponent((await params).id)}`, { method: "PATCH", body: JSON.stringify({ resolved: !!resolved }) });
}
