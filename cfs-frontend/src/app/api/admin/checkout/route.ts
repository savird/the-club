// The Val team checks out a member's cart for them. The backend applies the same rules as any
// checkout (the promo code, Arizona's limit, Val's order limit, service fee and tax), empties the cart, puts the order on the
// Deliveries board and texts the member that it's placed.
import { adminProxy } from "@/lib/admin/session";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const b = (await req.json().catch(() => ({}))) as { member?: string; day?: string; slot?: string; address?: string; address_line?: string; promo?: string; notify?: boolean };
  if (!b.member) return Response.json({ message: "Pick a member." }, { status: 400 });
  return adminProxy(req, "/orders/checkout", {
    method: "POST",
    body: JSON.stringify({ member: b.member, day: b.day, slot: b.slot, address: b.address, address_line: b.address_line, promo: b.promo, notify: b.notify !== false }),
    signal: AbortSignal.timeout(20_000),
  });
}
