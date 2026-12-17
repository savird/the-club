import { clearCookie } from "@/lib/admin/auth";

export const runtime = "nodejs";

export async function POST() {
  return Response.json({ ok: true }, { headers: { "Set-Cookie": clearCookie() } });
}
