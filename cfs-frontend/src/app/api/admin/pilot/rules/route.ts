// The pilot's rules: who may join and order, where drivers pick up, license numbers (owners only; the backend checks).
import { adminProxy } from "@/lib/admin/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = (req: Request) => adminProxy(req, "/admin/pilot/rules");
export const PUT = async (req: Request) => adminProxy(req, "/admin/pilot/rules", { method: "PUT", body: await req.text() });
