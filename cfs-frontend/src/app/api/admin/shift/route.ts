// Who support calls ring right now. POST turns someone's calls on or off, or swaps in a replacement.
import { adminProxy } from "@/lib/admin/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = (req: Request) => adminProxy(req, "/admin/shift");
export const POST = async (req: Request) => adminProxy(req, "/admin/shift", { method: "POST", body: await req.text() });
