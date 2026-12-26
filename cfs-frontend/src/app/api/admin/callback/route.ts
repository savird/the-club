// Call a member back: their phone rings and, when they answer, they're connected to the
// representative, the same as "Speak to someone". Logged in the call log as a call-back.
import { MEMBERS } from "@/lib/data";
import { loadData } from "@/lib/data-server";
import { e164 } from "@/lib/callScript";
import { callProvider, callbackBase, placeCall, repNumber } from "@/lib/calls";
import { refuseUnless } from "@/lib/admin/session";
import { agentFetch } from "@/lib/agent/upstream";

export const runtime = "nodejs";

type Entry = { id: string; member: string; phone: string; via: "callback"; provider: string; status: "ringing" | "failed" };
/** The call log lives in the backend. */
const logCall = (entry: Entry) =>
  agentFetch("/calls", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(entry) }).catch(() => null);
const resolveCall = (id: string) =>
  agentFetch(`/calls/${encodeURIComponent(id)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ resolved: true }) }).catch(() => null);

export async function POST(req: Request) {
  await loadData();
  const refused = await refuseUnless(req, "calls.handle");
  if (refused) return refused;
  const { member: id, call } = (await req.json().catch(() => ({}))) as { member?: string; call?: string };
  const member = MEMBERS.find((m) => m.id === id);
  const phone = member ? e164(member.phone) : "";
  const provider = callProvider();
  if (!phone) return Response.json({ message: "That member has no phone number." }, { status: 400 });
  if (!provider || !repNumber()) return Response.json({ message: "Calling isn't set up here." }, { status: 503 });

  const callId = crypto.randomUUID().slice(0, 12);
  const entry = { id: callId, member: member!.id, phone, via: "callback" as const, provider: provider.name };
  try {
    const r = await placeCall({ provider, to: phone, kind: "bridge", callId, base: callbackBase("") });
    if (!r.ok) {
      console.error("Call-back failed", r.status, (await r.text().catch(() => "")).slice(0, 300));
      await logCall({ ...entry, status: "failed" });
      return Response.json({ message: "The call couldn't be placed." }, { status: 502 });
    }
    await logCall({ ...entry, status: "ringing" });
    if (call) await resolveCall(call); // following up on a missed call handles it
    return Response.json({ ok: true });
  } catch {
    await logCall({ ...entry, status: "failed" });
    return Response.json({ message: "The call couldn't be placed." }, { status: 502 });
  }
}
