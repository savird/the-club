// The team's stock table, and what they change in it (cfs-backend/app/api/stock.py).
import { adminProxy } from "@/lib/admin/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300; // "Check now" reads the whole menu, slowly on purpose

type Ctx = { params: Promise<{ path?: string[] }> };
const at = async ({ params }: Ctx) => ["/admin/stock", ...((await params).path ?? []).map(encodeURIComponent)].join("/");

export const GET = async (req: Request, ctx: Ctx) => adminProxy(req, await at(ctx));
export const POST = async (req: Request, ctx: Ctx) => adminProxy(req, await at(ctx), { method: "POST", body: (await req.text()) || "{}" });
