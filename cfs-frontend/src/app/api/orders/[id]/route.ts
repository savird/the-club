// One order: its status, driver and times. Shown to the member who placed it, to whoever opens the link
// texted to them (?k=), and to the team.
import { adminHeaders } from "@/lib/admin/session";
import { agentProxy } from "@/lib/agent/upstream";
import { memberHeaders } from "@/lib/member/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const k = new URL(req.url).searchParams.get("k") ?? "";
  return agentProxy(`/orders/${encodeURIComponent((await params).id)}?k=${encodeURIComponent(k)}`, { headers: { ...memberHeaders(req), ...adminHeaders(req) } });
}
