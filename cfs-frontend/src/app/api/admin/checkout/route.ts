// The Club team checks out a member's cart for them. The backend applies the same rules as any
// checkout (Arizona's purchase limit, tax, free delivery), empties the cart, puts the order on the
// Deliveries board and texts the member that it's placed.
import { denied, isAdmin } from "@/lib/admin/auth";
import { agentProxy } from "@/lib/agent/upstream";

export const runtime = "nodejs";

export async function POST(req: Request) {
  if (!isAdmin(req)) return denied();
  const b = (await req.json().catch(() => ({}))) as { member?: string; day?: string; slot?: string; address?: string; notify?: boolean };
  if (!b.member) return Response.json({ message: "Pick a member." }, { status: 400 });
  return agentProxy("/orders/checkout", {
    method: "POST",
    body: JSON.stringify({ member: b.member, day: b.day, slot: b.slot, address: b.address, notify: b.notify !== false }),
    signal: AbortSignal.timeout(20_000),
  });
}
