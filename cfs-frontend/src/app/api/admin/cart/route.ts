// The Club team changes a member's cart. The member's open site picks it up within a second and
// shows a "From the Club team" card.
import { MEMBERS } from "@/lib/data";
import { loadData } from "@/lib/data-server";
import { denied, isAdmin } from "@/lib/admin/auth";
import { changeCart } from "@/lib/admin/store";

export const runtime = "nodejs";

export async function POST(req: Request) {
  await loadData();
  if (!isAdmin(req)) return denied();
  const b = (await req.json().catch(() => ({}))) as { member?: string; op?: string; id?: string; qty?: number };
  const qty = Math.max(0, Math.min(50, Math.round(Number(b.qty ?? 1))));
  if (!MEMBERS.some((m) => m.id === b.member) || !b.id || !["add", "set", "remove"].includes(b.op ?? "")) {
    return Response.json({ message: "Bad request." }, { status: 400 });
  }
  try {
    const cart = await changeCart(b.member!, b.op as "add" | "set" | "remove", b.id, qty || (b.op === "add" ? 1 : 0));
    return Response.json({ ok: true, cart });
  } catch (e) {
    return Response.json({ message: (e as Error).message }, { status: 400 });
  }
}
