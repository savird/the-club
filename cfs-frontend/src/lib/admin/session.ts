// Server-only: the dashboard's sign-in. An admin signs in with an approved number and a code Val texts
// to it; the backend returns a random session token, kept here in an httpOnly cookie. Every request
// passes it back, and the backend checks that the number is still on the list and what its role allows,
// so removing a number signs it out. (lib/driver/session.ts is the driver app's separate sign-in.)
import { agentFetch, agentProxy } from "@/lib/agent/upstream";

const COOKIE = "val_admin";
const TTL_S = 60 * 60 * 12; // the backend's SESSION_TTL_S

export type AdminMe = { phone: string; name: string; role: "owner" | "staff"; actions: string[] };

const cookie = (value: string, maxAge: number) =>
  `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${process.env.NODE_ENV === "production" ? "; Secure" : ""}`;
export const setSession = (token: string) => cookie(token, TTL_S);
export const clearSession = () => cookie("", 0);

const token = (req: Request) =>
  (req.headers.get("cookie") ?? "").split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) ?? "";

export function adminHeaders(req: Request) {
  return { "x-admin-session": token(req) };
}

/** Passes an admin's request to the backend, which checks their session and role. */
export const adminProxy = (req: Request, path: string, init: RequestInit = {}) => agentProxy(path, { ...init, headers: adminHeaders(req) });

/** Whether this browser is signed in to the dashboard, for the admin pages. "unknown": the backend didn't answer. */
export async function adminState(cookies: string): Promise<"in" | "out" | "unknown"> {
  const t = cookies.split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  if (!t) return "out";
  try {
    const r = await agentFetch("/admin/auth/me", { headers: { "x-admin-session": t }, cache: "no-store" });
    return r.ok ? "in" : r.status === 401 ? "out" : "unknown";
  } catch {
    return "unknown";
  }
}

/** For routes that do their work here instead of in the backend: null when allowed, else the refusal to return. */
export async function refuseUnless(req: Request, action: string): Promise<Response | null> {
  try {
    const r = await agentFetch("/admin/auth/me", { headers: adminHeaders(req), cache: "no-store" });
    if (!r.ok) return Response.json({ message: "Sign in as an admin." }, { status: 401 });
    const me = (await r.json()) as AdminMe;
    return me.actions.includes(action) ? null : Response.json({ message: "Your role can't do that. Ask an owner." }, { status: 403 });
  } catch {
    return Response.json({ message: "Couldn't reach the backend. Is it running?" }, { status: 502 });
  }
}
