// The iOS driver app's sign-in. It opens /api/driver only; the dashboard signs in at /api/admin/auth.
import { checkLogin, sessionCookie } from "@/lib/admin/auth";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const { email = "", password = "" } = (await req.json().catch(() => ({}))) as { email?: string; password?: string };
  if (!checkLogin(String(email), String(password))) {
    return Response.json({ message: "That email or password isn't an admin account." }, { status: 401 });
  }
  return Response.json({ ok: true }, { headers: { "Set-Cookie": sessionCookie() } });
}
