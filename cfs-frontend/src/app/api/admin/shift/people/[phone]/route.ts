// Remove a number that only takes support calls (owners only).
import { adminProxy } from "@/lib/admin/session";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ phone: string }> };

export const DELETE = async (req: Request, { params }: Ctx) => adminProxy(req, `/admin/shift/people/${encodeURIComponent((await params).phone)}`, { method: "DELETE" });
