// The iOS driver app's sign-in. It opens /api/driver only; the dashboard signs in at /api/admin/auth.
import { checkLogin, configured, sessionCookie } from "@/lib/admin/auth";
import { agentFetch, callerHeaders } from "@/lib/agent/upstream";

export const runtime = "nodejs";

export async function POST(req: Request) {
  if (!configured()) return Response.json({ message: "The driver app's sign-in isn't set up yet. Set ADMIN_EMAIL and ADMIN_PASSWORD (12 characters or more)." }, { status: 503 });
  // Guesses are counted by the backend, which every copy of this site shares.
  const tries = await agentFetch("/driver/login/try", { method: "POST", headers: callerHeaders(req) }).catch(() => null);
  if (tries?.status !== 200) {
    const busy = tries?.status === 429;
    return Response.json({ message: busy ? "Too many tries. Wait 15 minutes, then try again." : "Couldn't sign in just now. Try again." }, { status: busy ? 429 : 503 });
  }
  const { email = "", password = "" } = (await req.json().catch(() => ({}))) as { email?: string; password?: string };
  if (!checkLogin(String(email), String(password))) {
    return Response.json({ message: "That email or password isn't an admin account." }, { status: 401 });
  }
  return Response.json({ ok: true }, { headers: { "Set-Cookie": sessionCookie() } });
}
