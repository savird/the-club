// "Speak to someone": calls the signed-in member's own phone (from their profile, never a number the
// page sends) and, when they answer, connects them to the representative (REP_CALL_TO), with the
// club's number as caller ID on both legs, so neither side sees the other's number.
// A guest types the number to call instead (the "Speak to someone" popup); that's limited per
// visitor so the public demo can't be used to ring arbitrary phones over and over.
// Every call goes in the call log (the admin's queue); the phone service reports how it went.
// CALL_PROVIDER picks the service: "telnyx" or "twilio" (default). Credentials stay on the server.
import { MEMBERS } from "@/lib/data";
import { loadData } from "@/lib/data-server";
import { e164 } from "@/lib/callScript";
import { callProvider, callbackBase, originOf, placeCall, repNumber } from "@/lib/calls";
import { agentFetch } from "@/lib/agent/upstream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const COOLDOWN_MS = 30_000;
const lastCall = new Map<string, number>(); // per number called, so one tap can't ring twice
const FAILED = { ok: false, message: "The call couldn't be placed. Try again shortly." };
const GUEST_LIMIT = 3; // guest calls per visitor (IP) per window
const GUEST_WINDOW_MS = 10 * 60_000;
const guestCalls = new Map<string, number[]>();

function guestAllowed(ip: string) {
  const now = Date.now();
  const recent = (guestCalls.get(ip) ?? []).filter((t) => now - t < GUEST_WINDOW_MS);
  if (recent.length >= GUEST_LIMIT) return false;
  guestCalls.set(ip, [...recent, now]);
  return true;
}

function logCall(entry: Record<string, unknown>) {
  return agentFetch(`/calls`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(entry) }).catch(() => null);
}

export async function POST(req: Request) {
  await loadData();
  const provider = callProvider();
  const rep = repNumber();
  if (!provider || !rep) {
    return Response.json({ ok: false, message: "Calling isn't set up yet." }, { status: 503 });
  }
  const body = (await req.json().catch(() => ({}))) as { member_id?: string; phone?: string };
  const member = MEMBERS.find((m) => m.id === body.member_id);
  let memberPhone = member ? e164(member.phone) : "";
  if (!member) {
    // a guest: they must give a US number to be called on
    memberPhone = e164(String(body.phone ?? ""));
    if (!memberPhone) {
      return Response.json({ ok: false, message: "Enter a 10-digit US phone number." }, { status: 400 });
    }
    const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";
    if (!guestAllowed(ip)) {
      return Response.json({ ok: false, message: "Too many calls from here. Try again in a few minutes." }, { status: 429 });
    }
  }
  const to = memberPhone || rep;

  if (Date.now() - (lastCall.get(to) ?? 0) < COOLDOWN_MS) {
    return Response.json({
      ok: true,
      bridged: !!memberPhone,
      message: memberPhone ? "We're already calling your phone." : "A representative is already being called.",
    });
  }
  lastCall.set(to, Date.now()); // claim the slot before the call service answers (about 2s)

  const callId = crypto.randomUUID().slice(0, 12);
  const entry = { id: callId, member: member?.id ?? null, phone: memberPhone, via: "button", provider: provider.name };
  try {
    const r = await placeCall({ provider, to, kind: memberPhone ? "bridge" : "announce", callId, base: callbackBase(originOf(req)) });
    if (!r.ok) {
      console.error("Call failed", r.status, (await r.text().catch(() => "")).slice(0, 300));
      lastCall.delete(to);
      await logCall({ ...entry, status: "failed" });
      return Response.json(FAILED, { status: 502 });
    }
    await logCall(entry);
    return Response.json({
      ok: true,
      bridged: !!memberPhone,
      message: memberPhone ? "Calling your phone now. Pick up and we'll connect you." : "A representative is being called.",
    });
  } catch {
    lastCall.delete(to);
    await logCall({ ...entry, status: "failed" });
    return Response.json(FAILED, { status: 502 });
  }
}
