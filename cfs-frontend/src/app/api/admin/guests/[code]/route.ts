// The team changes a guest's cart; the guest's open page shows it within about a second.
import { denied, isAdmin } from "@/lib/admin/auth";
import { agentProxy } from "@/lib/agent/upstream";

export const runtime = "nodejs";

export async function POST(req: Request, { params }: { params: Promise<{ code: string }> }) {
  if (!isAdmin(req)) return denied();
  return agentProxy(`/admin/guests/${encodeURIComponent((await params).code)}/cart`, { method: "POST", body: await req.text() });
}
