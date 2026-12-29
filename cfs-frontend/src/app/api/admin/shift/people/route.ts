// Add a number that only takes support calls (owners only).
import { adminProxy } from "@/lib/admin/session";

export const runtime = "nodejs";

export const POST = async (req: Request) => adminProxy(req, "/admin/shift/people", { method: "POST", body: await req.text() });
