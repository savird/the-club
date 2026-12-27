// Signs out of the dashboard, and of the driver app (which calls this too).
import { adminHeaders, clearSession } from "@/lib/admin/session";
import { agentFetch } from "@/lib/agent/upstream";
import { clearDriver, driverHeaders } from "@/lib/driver/session";

export const runtime = "nodejs";

export async function POST(req: Request) {
  await Promise.all([
    agentFetch("/admin/auth/logout", { method: "POST", headers: adminHeaders(req) }).catch(() => null),
    agentFetch("/driver/login/out", { method: "POST", headers: driverHeaders(req) }).catch(() => null),
  ]);
  const headers = new Headers();
  headers.append("Set-Cookie", clearSession());
  headers.append("Set-Cookie", clearDriver());
  return Response.json({ ok: true }, { headers });
}
