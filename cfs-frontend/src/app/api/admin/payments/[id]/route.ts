// One eZePay payment: mark it settled, or simulate an ACH return (e.g. R01, insufficient funds).
import { adminProxy } from "@/lib/admin/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const b = await req.json().catch(() => ({}));
  const action = b?.action === "settle" || b?.action === "return" ? b.action : null;
  if (!action) return Response.json({ message: "Action must be settle or return." }, { status: 400 });
  const code = typeof b?.code === "string" ? b.code.slice(0, 4) : undefined;
  return adminProxy(req, `/admin/payments/${encodeURIComponent(id.slice(0, 64))}`, {
    method: "POST",
    body: JSON.stringify(code ? { action, code } : { action }),
  });
}
