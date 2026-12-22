// eZePay (mock): open a payment session for a placed order (the secure hand-off from checkout).
import { agentProxy } from "@/lib/agent/upstream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  return agentProxy("/ezepay/sessions", { method: "POST", body: await req.text() });
}
