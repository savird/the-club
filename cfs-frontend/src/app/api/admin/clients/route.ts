// An owner makes a member's account for them (the backend checks who is asking).
import { adminProxy } from "@/lib/admin/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = async (req: Request) => adminProxy(req, "/admin/clients", { method: "POST", body: await req.text() });
