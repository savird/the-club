// Server-only: the iOS driver app's sign-in (the installed build only knows email and password). It opens
// /api/driver and nothing else; the dashboard uses session.ts. ADMIN_EMAIL / ADMIN_PASSWORD (default
// admin@rla.com / rla) are checked on the server; a signed, httpOnly cookie lasts 12 hours.
import { createHmac, timingSafeEqual } from "node:crypto";

export const COOKIE = "club_admin";
const TTL_S = 60 * 60 * 12;
const EMAIL = () => (process.env.ADMIN_EMAIL || "admin@rla.com").toLowerCase();
const PASSWORD = () => process.env.ADMIN_PASSWORD || "rla";
const SECRET = () => process.env.ADMIN_SECRET || process.env.KV_REST_API_TOKEN || `club-admin:${PASSWORD()}`;

const sign = (payload: string) => createHmac("sha256", SECRET()).update(payload).digest("base64url");
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function checkLogin(email: string, password: string) {
  return same(email.trim().toLowerCase(), EMAIL()) && same(password, PASSWORD());
}

export function sessionCookie() {
  const exp = Math.floor(Date.now() / 1000) + TTL_S;
  const value = `${exp}.${sign(String(exp))}`;
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${TTL_S}${secure}`;
}

export const clearCookie = () => `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;

export function isAdmin(req: Request) {
  const raw = (req.headers.get("cookie") ?? "").split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`));
  const [exp, mac] = (raw?.slice(COOKIE.length + 1) ?? "").split(".");
  if (!exp || !mac || Number(exp) < Date.now() / 1000) return false;
  return same(mac, sign(exp));
}

export const denied = () => Response.json({ message: "Sign in as an admin." }, { status: 401 });
