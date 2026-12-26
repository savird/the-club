// One approved admin number: change its role, or remove it (which ends its access right away).
import { adminProxy } from "@/lib/admin/session";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ phone: string }> };
const path = async ({ params }: Ctx) => `/admin/team/${encodeURIComponent((await params).phone)}`;

export const PATCH = async (req: Request, ctx: Ctx) => adminProxy(req, await path(ctx), { method: "PATCH", body: await req.text() });
export const DELETE = async (req: Request, ctx: Ctx) => adminProxy(req, await path(ctx), { method: "DELETE" });
