// Server-only: the iOS driver app's sign-in (the installed build only knows email and password). It opens
// /api/driver and nothing else; the dashboard uses session.ts. ADMIN_EMAIL and ADMIN_PASSWORD must be set:
// without them nobody can sign in. A signed, httpOnly cookie lasts 12 hours.
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const COOKIE = "club_admin";
const TTL_S = 60 * 60 * 12;
const EMAIL = () => (process.env.ADMIN_EMAIL ?? "").trim().toLowerCase();
const PASSWORD = () => process.env.ADMIN_PASSWORD ?? "";
/** The driver app's sign-in has been set up on this site. */
export const configured = () => !!EMAIL() && PASSWORD().length >= 12;
// Changing the password signs every driver out.
const SECRET = () => `${process.env.ADMIN_SECRET ?? ""}:${EMAIL()}:${PASSWORD()}`;

const sign = (payload: string) => createHmac("sha256", SECRET()).update(payload).digest("base64url");
const same = (a: string, b: string) => timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());

export function checkLogin(email: string, password: string) {
  return configured() && same(email.trim().toLowerCase(), EMAIL()) && same(password, PASSWORD());
}

export function sessionCookie() {
  const exp = Math.floor(Date.now() / 1000) + TTL_S;
  const value = `${exp}.${sign(String(exp))}`;
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${TTL_S}${secure}`;
}

export const clearCookie = () => `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;

export function isAdmin(req: Request) {
  if (!configured()) return false;
  const raw = (req.headers.get("cookie") ?? "").split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`));
  const [exp, mac] = (raw?.slice(COOKIE.length + 1) ?? "").split(".");
  if (!exp || !mac || Number(exp) < Date.now() / 1000) return false;
  return same(mac, sign(exp));
}

export const denied = () => Response.json({ message: "Sign in as an admin." }, { status: 401 });
