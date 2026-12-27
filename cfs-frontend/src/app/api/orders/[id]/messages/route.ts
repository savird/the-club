// Messages with the driver, on the order page. The member (or whoever has the texted link, ?k=) reads and
// writes; the team can read. The driver's side is /api/driver/<driver>/orders/<order>/messages.
import { adminHeaders } from "@/lib/admin/session";
import { agentProxy } from "@/lib/agent/upstream";
import { memberHeaders, memberProxy } from "@/lib/member/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const target = async (req: Request, params: Promise<{ id: string }>) =>
  `/orders/${encodeURIComponent((await params).id)}/messages?k=${encodeURIComponent(new URL(req.url).searchParams.get("k") ?? "")}`;

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return agentProxy(await target(req, params), { headers: { ...memberHeaders(req), ...adminHeaders(req) } });
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return memberProxy(req, await target(req, params), { method: "POST", body: await req.text() });
}
