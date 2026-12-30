// Works out today's delivery routes for the drivers picked. Nothing is saved or sent (the backend checks who may).
import { adminProxy } from "@/lib/admin/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = async (req: Request) => adminProxy(req, "/admin/routes/plan", { method: "POST", body: await req.text() });
