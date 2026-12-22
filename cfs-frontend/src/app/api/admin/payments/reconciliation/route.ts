// The day's eZePay reconciliation file (CSV), passed through with its download name.
import { denied, isAdmin } from "@/lib/admin/auth";
import { agentFetch } from "@/lib/agent/upstream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!isAdmin(req)) return denied();
  const raw = new URL(req.url).searchParams.get("date") ?? "";
  const date = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : "";
  try {
    const r = await agentFetch(`/admin/payments/reconciliation?date=${encodeURIComponent(date)}`, { cache: "no-store" });
    const headers = new Headers({ "Content-Type": r.headers.get("Content-Type") ?? "text/csv; charset=utf-8", "Cache-Control": "no-store" });
    const cd = r.headers.get("Content-Disposition");
    if (cd) headers.set("Content-Disposition", cd);
    return new Response(r.body, { status: r.status, headers });
  } catch {
    return Response.json({ message: "Couldn't reach the backend. Is it running?" }, { status: 502 });
  }
}
