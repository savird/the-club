// Gives the routes to their drivers and, if asked, texts members their delivery time (the backend checks who may).
import { adminProxy } from "@/lib/admin/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = async (req: Request) => adminProxy(req, "/admin/routes/send", { method: "POST", body: await req.text() });
