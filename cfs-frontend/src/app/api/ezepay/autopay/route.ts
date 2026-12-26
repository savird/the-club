// A member's eZePay auto-pay setting and statements , kept on the agent like the shared cart.
import { memberProxy } from "@/lib/member/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return memberProxy(req, "/ezepay/autopay");
}

export async function PUT(req: Request) {
  const b = await req.json().catch(() => ({}));
  if (typeof b?.autopay !== "boolean") return Response.json({ message: "autopay must be true or false." }, { status: 400 });
  return memberProxy(req, "/ezepay/autopay", { method: "PUT", body: JSON.stringify({ autopay: b.autopay }) });
}
