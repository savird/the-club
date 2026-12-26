// Each member's shared cart lives on the agent (?member=<id>, or ?guest=<id> before they join), so a text to Val shows up here in real time.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { agentFetch } from "@/lib/agent/upstream";


/** The address people reach the site at (e.g. the demo tunnel), so links Val texts open on a phone. */
function origin(req: Request) {
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "";
  const proto = req.headers.get("x-forwarded-proto") ?? "http";
  return host ? `${proto.split(",")[0]}://${host.split(",")[0]}` : "";
}

const json = { "Content-Type": "application/json", "Cache-Control": "no-store" };

/** Whose cart: a guest's when the page says so, otherwise the member's. */
const whose = (q: URLSearchParams) =>
  q.get("guest") ? `guest=${encodeURIComponent(q.get("guest")!)}` : `member=${encodeURIComponent(q.get("member") ?? "")}`;

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const since = q.get("since") ?? "0";
  try {
    const r = await agentFetch(`/cart?since=${encodeURIComponent(since)}&${whose(q)}`, { headers: { "x-club-origin": origin(req) }, cache: "no-store" });
    return new Response(r.body, { status: r.status, headers: json });
  } catch {
    return Response.json({ message: "The concierge service isn't running." }, { status: 502 });
  }
}

export async function PUT(req: Request) {
  const q = new URL(req.url).searchParams;
  try {
    const r = await agentFetch(`/cart?${whose(q)}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: await req.text() });
    return new Response(r.body, { status: r.status, headers: json });
  } catch {
    return Response.json({ message: "The concierge service isn't running." }, { status: 502 });
  }
}
