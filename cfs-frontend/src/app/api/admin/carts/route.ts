// Find someone's cart by name, phone, email, username or order number.
import { adminProxy } from "@/lib/admin/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = (req: Request) => adminProxy(req, `/admin/carts/find?q=${encodeURIComponent((new URL(req.url).searchParams.get("q") ?? "").slice(0, 80))}`);
