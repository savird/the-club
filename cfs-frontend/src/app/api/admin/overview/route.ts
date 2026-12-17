// Everything the admin dashboard shows (members with their live carts, calls, orders, drivers),
// from the backend. Polled every couple of seconds.
import { denied, isAdmin } from "@/lib/admin/auth";
import { agentProxy } from "@/lib/agent/upstream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!isAdmin(req)) return denied();
  return agentProxy("/admin/overview");
}
