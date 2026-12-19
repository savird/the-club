// Onfleet's webhooks (drivers starting and finishing deliveries) arrive here, the public address,
// and go to the backend unchanged. The backend checks Onfleet's signature on the raw body, so the
// body is passed through byte for byte.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { agentFetch } from "@/lib/agent/upstream";

const plain = { "Content-Type": "text/plain", "Cache-Control": "no-store" };

// Onfleet confirms a new webhook with ?check=... and expects the value back.
export async function GET(req: Request) {
  const check = new URL(req.url).searchParams.get("check") ?? "";
  try {
    const r = await agentFetch(`/onfleet/webhook?check=${encodeURIComponent(check)}`, { cache: "no-store" });
    return new Response(await r.text(), { status: r.status, headers: plain });
  } catch {
    return new Response("", { status: 502, headers: plain });
  }
}

export async function POST(req: Request) {
  try {
    const r = await agentFetch("/onfleet/webhook", {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json", "x-onfleet-signature": req.headers.get("x-onfleet-signature") ?? "" },
      body: await req.arrayBuffer(),
    });
    return new Response(r.body, { status: r.status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ message: "Couldn't reach the backend." }, { status: 502 });
  }
}
