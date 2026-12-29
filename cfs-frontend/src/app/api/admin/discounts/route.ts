// The discount percentages and promo codes (owners only; the backend checks).
import { adminProxy } from "@/lib/admin/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = (req: Request) => adminProxy(req, "/admin/discounts");
export const PUT = async (req: Request) => adminProxy(req, "/admin/discounts", { method: "PUT", body: await req.text() });
