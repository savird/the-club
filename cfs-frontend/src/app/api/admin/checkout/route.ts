// The Club team checks out a member's cart for them. Nora's agent applies the same rules as any
// checkout (Arizona's purchase limit, tax, free delivery), empties the cart, puts the order on the
// Deliveries board and texts the member that it's placed.
import { MEMBERS } from "@/lib/data";
import { loadData } from "@/lib/data-server";
import { denied, isAdmin } from "@/lib/admin/auth";
import { agentFetch } from "@/lib/agent/upstream";

export const runtime = "nodejs";

export async function POST(req: Request) {
  await loadData();
  if (!isAdmin(req)) return denied();
  const b = (await req.json().catch(() => ({}))) as { member?: string; day?: string; slot?: string; address?: string; notify?: boolean };
  if (!MEMBERS.some((m) => m.id === b.member)) return Response.json({ message: "Pick a member." }, { status: 400 });
  try {
    const r = await agentFetch(`/orders/checkout`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ member: b.member, day: b.day, slot: b.slot, address: b.address, notify: b.notify !== false }),
      signal: AbortSignal.timeout(20_000),
    });
    return new Response(r.body, { status: r.status, headers: { "Content-Type": "application/json" } });
  } catch {
    return Response.json({ message: "Couldn't reach Nora to place the order. Is the agent running?" }, { status: 502 });
  }
}
