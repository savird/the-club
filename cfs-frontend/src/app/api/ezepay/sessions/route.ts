// eZePay (mock): open a payment session for a placed order (the secure hand-off from checkout).
import { memberProxy } from "@/lib/member/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  return memberProxy(req, "/ezepay/sessions", { method: "POST", body: await req.text() });
}
