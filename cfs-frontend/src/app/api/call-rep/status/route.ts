// The phone service's report when a call ends (StatusCallback). If the member never picked up the
// club's call, it's logged as unanswered; a call that did connect keeps the outcome the Dial reported.
import { agentFetch } from "@/lib/agent/upstream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const call = new URL(req.url).searchParams.get("call") ?? "";
  const form = new URLSearchParams(await req.text().catch(() => ""));
  const s = (form.get("CallStatus") ?? "").toLowerCase();
  const status = s === "no-answer" || s === "busy" || s === "canceled" ? "unanswered" : s === "failed" ? "failed" : null;
  if (call && status) {
    await agentFetch(`/calls/${encodeURIComponent(call)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status }),
    }).catch(() => null);
  }
  return new Response(null, { status: 204 });
}
