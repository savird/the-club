// The phone service asks here what to do next on a call (TeXML / TwiML); the backend answers.
// Telnyx's TeXML application points here too, so someone dialing Val's number arrives without a ?step.
import { agentFetch, callerHeaders } from "@/lib/agent/upstream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const XML = { "Content-Type": "text/xml", "Cache-Control": "no-store" };

async function texml(req: Request) {
  try {
    const r = await agentFetch(`/calls/texml${new URL(req.url).search}`, {
      method: "POST",
      headers: { ...callerHeaders(req), "x-twilio-signature": req.headers.get("x-twilio-signature") ?? "" },
      body: req.method === "POST" ? await req.text() : "",
    });
    if (r.ok) return new Response(await r.text(), { headers: XML });
  } catch {}
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?><Response><Say voice="Polly.Joanna">Sorry, we can't take your call right now. Please try again shortly.</Say><Hangup/></Response>`,
    { headers: XML },
  );
}

export const GET = texml;
export const POST = texml;
