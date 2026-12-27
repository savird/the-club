// eZePay payments for the team console: every payment, today's totals, orders awaiting payment and the postback log.
import { adminProxy } from "@/lib/admin/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return adminProxy(req, "/admin/payments");
}
