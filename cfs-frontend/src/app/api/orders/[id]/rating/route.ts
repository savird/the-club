// The member rates their driver after the delivery (stars and an optional comment). The backend
// takes one rating per order, and only once it's delivered.
import { memberProxy } from "@/lib/member/session";

export const runtime = "nodejs";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const k = new URL(req.url).searchParams.get("k") ?? "";
  return memberProxy(req, `/orders/${encodeURIComponent((await params).id)}/rating?k=${encodeURIComponent(k)}`, { method: "POST", body: await req.text() });
}
