// The team moves a delivery along (confirmed → packed → out → delivered, or canceled) and assigns
// its driver. The member's tracking page follows within a couple of seconds, and Nora texts the
// member about each step (unless the team turns that off for this change).
import { denied, isAdmin } from "@/lib/admin/auth";
import { drivers } from "@/lib/admin/drivers";
import { loadData } from "@/lib/data-server";
import { noteOrderText, orders, updateOrder, type OrderStatus } from "@/lib/admin/store";
import { agentFetch } from "@/lib/agent/upstream";

export const runtime = "nodejs";

const STATUSES: OrderStatus[] = ["confirmed", "packed", "out", "delivered", "canceled"];
const TEXTED: OrderStatus[] = ["packed", "out", "delivered", "canceled"];

async function textMember(id: string, status: OrderStatus) {
  try {
    const r = await agentFetch(`/orders/${encodeURIComponent(id)}/notify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status }),
      signal: AbortSignal.timeout(15_000),
    });
    const d = (await r.json().catch(() => ({}))) as { sent?: boolean; text?: string; reason?: string; message?: string };
    return d.sent ? { sent: true, text: d.text } : { sent: false, reason: d.reason ?? d.message ?? `Nora answered HTTP ${r.status}.` };
  } catch {
    return { sent: false, reason: "Couldn't reach Nora to send the text." };
  }
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  await loadData();
  if (!isAdmin(req)) return denied();
  const id = (await params).id;
  const b = (await req.json().catch(() => ({}))) as { status?: string; driver?: string | null; notify?: boolean };
  if (b.status && !STATUSES.includes(b.status as OrderStatus)) return Response.json({ message: "Unknown status." }, { status: 400 });
  const driver = b.driver === undefined ? undefined : b.driver === null ? null : drivers().find((d) => d.id === b.driver);
  if (driver === undefined && b.driver !== undefined) return Response.json({ message: "Unknown driver." }, { status: 400 });
  const before = b.status ? (await orders()).find((x) => x.id === id)?.status : undefined;
  let o = await updateOrder(id, { status: b.status as OrderStatus | undefined, driver });
  if (!o) return Response.json({ message: "No such order." }, { status: 404 });
  const status = b.status as OrderStatus | undefined;
  if (status && status !== before && TEXTED.includes(status) && b.notify !== false) {
    const t = await textMember(id, status);
    o = (await noteOrderText(id, { status, ...t })) ?? o;
  }
  return Response.json({ ok: true, order: o });
}
