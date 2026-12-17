// The Club team changes a member's cart (the backend applies it). The member's open site picks it
// up within a second and shows a "From the Club team" card.
import { denied, isAdmin } from "@/lib/admin/auth";
import { agentProxy } from "@/lib/agent/upstream";

export const runtime = "nodejs";

export async function POST(req: Request) {
  if (!isAdmin(req)) return denied();
  return agentProxy("/admin/cart", { method: "POST", body: await req.text() });
}
