// eZePay's real-time postback (payment authorized / settled / returned). Public, like the other
// webhooks; the backend checks the x-ezepay-signature HMAC on the raw body.
import { agentFetch } from "@/lib/agent/upstream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const r = await agentFetch("/ezepay/postback", {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json", "x-ezepay-signature": req.headers.get("x-ezepay-signature") ?? "" },
      body: await req.arrayBuffer(),
    });
    return new Response(r.body, { status: r.status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ message: "Couldn't reach the backend." }, { status: 502 });
  }
}
