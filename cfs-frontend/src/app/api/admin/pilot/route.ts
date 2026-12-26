// When Val takes orders: the hours, days and daily cap (owners only; the backend checks).
import { adminProxy } from "@/lib/admin/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = (req: Request) => adminProxy(req, "/admin/pilot");
export const PUT = async (req: Request) => adminProxy(req, "/admin/pilot", { method: "PUT", body: await req.text() });
