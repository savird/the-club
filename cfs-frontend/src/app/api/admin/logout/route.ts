// Signs out of the dashboard, and of the driver app (which calls this too).
import { clearCookie } from "@/lib/admin/auth";
import { adminHeaders, clearSession } from "@/lib/admin/session";
import { agentFetch } from "@/lib/agent/upstream";

export const runtime = "nodejs";

export async function POST(req: Request) {
  await agentFetch("/admin/auth/logout", { method: "POST", headers: adminHeaders(req) }).catch(() => null);
  const headers = new Headers();
  headers.append("Set-Cookie", clearSession());
  headers.append("Set-Cookie", clearCookie());
  return Response.json({ ok: true }, { headers });
}
