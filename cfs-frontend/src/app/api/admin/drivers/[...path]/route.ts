// One driver: change their details (PATCH), delete them, set a password (POST .../password), or
// disable and enable them (POST .../active).
import { adminProxy } from "@/lib/admin/session";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ path: string[] }> };
const path = async ({ params }: Ctx) => `/admin/drivers/${(await params).path.map(encodeURIComponent).join("/")}`;

export const POST = async (req: Request, ctx: Ctx) => adminProxy(req, await path(ctx), { method: "POST", body: await req.text() });
export const PATCH = async (req: Request, ctx: Ctx) => adminProxy(req, await path(ctx), { method: "PATCH", body: await req.text() });
export const DELETE = async (req: Request, ctx: Ctx) => adminProxy(req, await path(ctx), { method: "DELETE" });
