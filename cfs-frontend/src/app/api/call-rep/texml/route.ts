// What the phone service does on a call (TeXML / TwiML). Telnyx's TeXML application points here, so:
//   - someone dials the club's number: they're logged and connected to the representative;
//   - ?step=after&call=<id>: the representative's leg finished; log connected or missed and tell
//     the member if nobody picked up;
//   - ?mode=announce: the guest version (the representative hears one recorded line).
import { afterDialXml, announceXml, bridgeXml, e164 } from "@/lib/callScript";
import { callbackBase, originOf, repNumber } from "@/lib/calls";
import { agentFetch } from "@/lib/agent/upstream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const xml = (body: string) => new Response(body, { headers: { "Content-Type": "text/xml", "Cache-Control": "no-store" } });

async function params(req: Request) {
  const q = new URL(req.url).searchParams;
  const form = req.method === "POST" ? new URLSearchParams(await req.text().catch(() => "")) : new URLSearchParams();
  return (k: string) => form.get(k) ?? q.get(k) ?? "";
}

async function texml(req: Request) {
  const p = await params(req);
  const rep = repNumber();
  const from = e164(process.env.TELNYX_FROM_NUMBER ?? process.env.TWILIO_FROM_NUMBER ?? "");

  if (p("step") === "after") {
    const status = p("DialCallStatus").toLowerCase();
    const answered = status === "completed" || status === "answered";
    if (p("call")) {
      await agentFetch(`/calls/${encodeURIComponent(p("call"))}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: answered ? "connected" : "missed" }),
      }).catch(() => null);
    }
    return xml(afterDialXml(answered));
  }
  if (p("mode") === "announce" || !rep || !from) return xml(announceXml());

  // Someone dialed the club's number: log it, then connect them like a member's call.
  const id = crypto.randomUUID().slice(0, 12);
  await agentFetch(`/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, phone: e164(p("From")) || p("From"), via: "inbound", provider: "telnyx" }),
  }).catch(() => null);
  return xml(bridgeXml(rep, from, `${callbackBase(originOf(req))}/api/call-rep/texml?step=after&call=${id}`));
}

export const GET = texml;
export const POST = texml;
