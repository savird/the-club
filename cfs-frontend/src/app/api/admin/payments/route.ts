// eZePay payments for the team console: every payment, today's totals, orders awaiting payment and the postback log.
import { denied, isAdmin } from "@/lib/admin/auth";
import { agentProxy } from "@/lib/agent/upstream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!isAdmin(req)) return denied();
  return agentProxy("/admin/payments");
}
