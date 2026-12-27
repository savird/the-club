// A payment the team takes over the phone (models eZePay's IVR / CSR payments) for an order awaiting payment.
import { adminProxy } from "@/lib/admin/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const b = await req.json().catch(() => ({}));
  const order_id = typeof b?.order_id === "string" ? b.order_id.slice(0, 64) : "";
  if (!order_id) return Response.json({ message: "Which order?" }, { status: 400 });
  return adminProxy(req, "/admin/payments/phone", { method: "POST", body: JSON.stringify({ order_id }) });
}
