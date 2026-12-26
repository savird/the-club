// Everything the admin dashboard shows (members with their live carts, calls, orders, drivers),
// from the backend. Polled every couple of seconds.
import { adminProxy } from "@/lib/admin/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return adminProxy(req, "/admin/overview");
}
