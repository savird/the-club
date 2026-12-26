// Guests who called lately, with their live carts; ?code= finds one by the code they read out.
import { adminProxy } from "@/lib/admin/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = (req: Request) => adminProxy(req, `/admin/guests?code=${encodeURIComponent((new URL(req.url).searchParams.get("code") ?? "").slice(0, 10))}`);
