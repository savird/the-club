// eZePay (mock): the member approves the ACH debit on the payment page.
import { agentProxy } from "@/lib/agent/upstream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ sid: string }> }) {
  return agentProxy(`/ezepay/sessions/${encodeURIComponent((await params).sid)}/authorize`, { method: "POST", body: await req.text() });
}
