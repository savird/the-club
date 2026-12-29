import { adminProxy } from "@/lib/admin/session";

// Your own PIN for admin by text. GET only says whether one is set.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const GET = (req: Request) => adminProxy(req, "/admin/pin");
export const PUT = async (req: Request) => adminProxy(req, "/admin/pin", { method: "PUT", body: await req.text() });
