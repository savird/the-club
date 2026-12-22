// A member's eZePay auto-pay setting and statements (?member=<id>), kept on the agent like the shared cart.
import { agentProxy } from "@/lib/agent/upstream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const who = (req: Request) => encodeURIComponent((new URL(req.url).searchParams.get("member") ?? "").slice(0, 80));

export async function GET(req: Request) {
  return agentProxy(`/ezepay/autopay?member=${who(req)}`);
}

export async function PUT(req: Request) {
  const b = await req.json().catch(() => ({}));
  if (typeof b?.autopay !== "boolean") return Response.json({ message: "autopay must be true or false." }, { status: 400 });
  return agentProxy(`/ezepay/autopay?member=${who(req)}`, { method: "PUT", body: JSON.stringify({ autopay: b.autopay }) });
}
