// Server-only: places a "Speak to someone" call through Telnyx or Twilio (CALL_PROVIDER).
// Used by /api/call-rep (the member's button) and by the admin's call-back.
import { announceXml, bridgeXml, e164 } from "@/lib/callScript";

export type Provider = { name: "telnyx" | "twilio"; from: string };

export function callProvider(): Provider | null {
  if ((process.env.CALL_PROVIDER ?? "").toLowerCase() === "telnyx") {
    const from = e164(process.env.TELNYX_FROM_NUMBER ?? "");
    const ok = process.env.TELNYX_API_KEY && process.env.TELNYX_ACCOUNT_SID && process.env.TELNYX_TEXML_APP_ID;
    return ok && from ? { name: "telnyx", from } : null;
  }
  const from = e164(process.env.TWILIO_FROM_NUMBER ?? "");
  return process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && from ? { name: "twilio", from } : null;
}

export const repNumber = () => e164(process.env.REP_CALL_TO ?? "");

/** Where the phone service reports back: the hosted shop, since it must be reachable from the internet. */
export function callbackBase(origin: string) {
  const local = !origin || /localhost|127\.0\.0\.1/.test(origin);
  return (process.env.CALL_CALLBACK_BASE || (local ? process.env.NORA_LINK_URL : origin) || "https://the-club-8lz9.vercel.app").replace(/\/+$/, "");
}

/**
 * Calls `to`. A member's call (bridge) says hello and connects them to the representative; a guest's
 * call (announce) rings the representative with one line. `callId` ties the service's reports
 * (did the member answer, did the representative pick up) to the call log.
 */
export async function placeCall(opts: { provider: Provider; to: string; kind: "bridge" | "announce"; callId: string; base: string }) {
  const { provider, to, kind, callId, base } = opts;
  const q = `call=${encodeURIComponent(callId)}`;
  const xml = kind === "bridge" ? bridgeXml(repNumber(), provider.from, `${base}/api/call-rep/texml?step=after&${q}`) : announceXml();
  const status = `${base}/api/call-rep/status?${q}`;

  if (provider.name === "telnyx") {
    return fetch(`https://api.telnyx.com/v2/texml/Accounts/${process.env.TELNYX_ACCOUNT_SID}/Calls`, {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.TELNYX_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        ApplicationSid: process.env.TELNYX_TEXML_APP_ID,
        To: to,
        From: provider.from,
        Texml: xml,
        StatusCallback: status,
        StatusCallbackMethod: "POST",
      }),
    });
  }
  // Trial Twilio accounts refuse inline TwiML, so the call fetches it from Twilio's echo twimlet.
  // REP_CALL_TWIML_URL (e.g. a TwiML Bin) replaces the guest line.
  const sid = process.env.TWILIO_ACCOUNT_SID!;
  return fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Calls.json`, {
    method: "POST",
    headers: {
      Authorization: "Basic " + Buffer.from(`${sid}:${process.env.TWILIO_AUTH_TOKEN}`).toString("base64"),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      To: to,
      From: provider.from,
      Url: (kind === "announce" && process.env.REP_CALL_TWIML_URL) || `https://twimlets.com/echo?${new URLSearchParams({ Twiml: xml })}`,
      StatusCallback: status,
    }),
  });
}

/** The address people reach the site at (behind Vercel or a tunnel). */
export function originOf(req: Request) {
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "";
  const proto = req.headers.get("x-forwarded-proto") ?? "http";
  return host ? `${proto.split(",")[0]}://${host.split(",")[0]}` : "";
}
