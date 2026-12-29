// The short code a shopper reads out so the team can open their cart: { code, expires }. For the signed-in
// member, or a guest (?guest=<id>). See cfs-backend/app/store/cart_codes.py.
import { memberProxy } from "@/lib/member/session";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const q = new URL(req.url).searchParams;
  return memberProxy(req, `/cart/code?${new URLSearchParams({ guest: q.get("guest") ?? "", member: q.get("member") ?? "" })}`, { method: "POST" });
}
