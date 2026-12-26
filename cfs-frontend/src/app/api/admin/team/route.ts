// The approved admin numbers: list them, add one (owners only; the backend checks).
import { adminProxy } from "@/lib/admin/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = (req: Request) => adminProxy(req, "/admin/team");
export const POST = async (req: Request) => adminProxy(req, "/admin/team", { method: "POST", body: await req.text() });
