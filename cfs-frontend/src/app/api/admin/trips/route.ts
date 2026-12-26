// Trip reports by member: the admin searches a username (or email, phone or name) and gets every
// delivery for that member with its filed trip report, newest first.
import { adminProxy } from "@/lib/admin/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const username = (new URL(req.url).searchParams.get("username") ?? "").slice(0, 80);
  return adminProxy(req, `/admin/trips?username=${encodeURIComponent(username)}`);
}
