// The Val team changes a member's cart (the backend applies it). The member's open site picks it
// up within a second and shows a "From the Val team" card.
import { adminProxy } from "@/lib/admin/session";

export const runtime = "nodejs";

export async function POST(req: Request) {
  return adminProxy(req, "/admin/cart", { method: "POST", body: await req.text() });
}
