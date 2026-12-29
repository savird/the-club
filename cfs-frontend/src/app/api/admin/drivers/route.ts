// The drivers: list them, add one (the backend checks the role). Passwords only ever go in.
import { adminProxy } from "@/lib/admin/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = (req: Request) => adminProxy(req, "/admin/drivers");
export const POST = async (req: Request) => adminProxy(req, "/admin/drivers", { method: "POST", body: await req.text() });
