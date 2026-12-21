// Trip reports by member: the admin searches a username (or email, phone or name) and gets every
// delivery for that member with its filed trip report, newest first.
import { denied, isAdmin } from "@/lib/admin/auth";
import { agentProxy } from "@/lib/agent/upstream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!isAdmin(req)) return denied();
  const username = (new URL(req.url).searchParams.get("username") ?? "").slice(0, 80);
  return agentProxy(`/admin/trips?username=${encodeURIComponent(username)}`);
}
