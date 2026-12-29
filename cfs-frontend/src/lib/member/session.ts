// Server-only: a customer's sign-in. The backend returns a random session token when their username
// and password are right; it's kept here in an httpOnly cookie, so nothing on the page can read or change who
// they are. Every request about them passes it on, and the backend works out the account from it.
import { agentProxy, callerHeaders } from "@/lib/agent/upstream";

const COOKIE = "val_member";
const TTL_S = 60 * 60 * 24 * 30; // the backend's SESSION_TTL_S

const cookie = (value: string, maxAge: number) =>
  `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${process.env.NODE_ENV === "production" ? "; Secure" : ""}`;
export const setSession = (token: string) => cookie(token, TTL_S);
export const clearSession = () => cookie("", 0);

const token = (req: Request) =>
  (req.headers.get("cookie") ?? "").split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) ?? "";

/** Who is asking (their sign-in, and where from), for the backend. */
export const memberHeaders = (req: Request) => ({ ...callerHeaders(req), "x-member-session": token(req) });

/** Passes a shopper's request to the backend with their sign-in. */
export const memberProxy = (req: Request, path: string, init: RequestInit = {}) => agentProxy(path, { ...init, headers: memberHeaders(req) });
