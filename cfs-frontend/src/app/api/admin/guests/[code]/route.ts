// Help a guest by their cart code. The guest's open page shows either change within about a second.
//   POST   change their cart
//   PATCH  suggest their name, email or mobile while they sign up (nothing else is accepted)
import { adminProxy } from "@/lib/admin/session";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ code: string }> };
const at = async ({ params }: Ctx, what: string) => `/admin/guests/${encodeURIComponent((await params).code)}/${what}`;

export const POST = async (req: Request, ctx: Ctx) => adminProxy(req, await at(ctx, "cart"), { method: "POST", body: await req.text() });
export const PATCH = async (req: Request, ctx: Ctx) => adminProxy(req, await at(ctx, "details"), { method: "PATCH", body: await req.text() });
