// eZePay (mock): what the payment page shows for a session (payee, amount, the order, enrolled account).
import { agentProxy } from "@/lib/agent/upstream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ sid: string }> }) {
  return agentProxy(`/ezepay/sessions/${encodeURIComponent((await params).sid)}`);
}
