// Guests who called lately, with their live carts; ?code= finds one by the code they read out.
import { denied, isAdmin } from "@/lib/admin/auth";
import { agentProxy } from "@/lib/agent/upstream";

export const runtime = "nodejs";

export async function GET(req: Request) {
  if (!isAdmin(req)) return denied();
  const code = new URL(req.url).searchParams.get("code") ?? "";
  return agentProxy(`/admin/guests?code=${encodeURIComponent(code)}`);
}
