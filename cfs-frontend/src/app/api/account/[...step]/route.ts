// A customer's account, passed on to the backend's /account (cfs-backend/app/api/account.py):
//   GET  me, orders
//   POST login     username and password: signs them in
//        start     joining: their username, password and number, for a ticket to join with
//        id        checks a photo of their ID (nothing is stored)
//        id/phone  a code for taking those photos on a phone; /state is how the phone is doing (both for the computer),
//                  /open and /photos are the phone's own, and need nothing but the code
//        text/state  whether their text to Val has come, which joining needs
//        join      makes the account and signs them in
//        code      a forgotten password: Val texts a code to the account's number
//        verify    the code, which allows a new password
//        password  sets it and signs them in
//        addresses saves a delivery address
//        logout
// The session token stays in an httpOnly cookie; it's never in what the page receives.
import { adminHeaders } from "@/lib/admin/session";
import { agentFetch, agentProxy, callerHeaders } from "@/lib/agent/upstream";
import { clearSession, memberHeaders, memberProxy, setSession } from "@/lib/member/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60; // reading an ID can take a while

type Params = { params: Promise<{ step: string[] }> };
const unknown = () => Response.json({ message: "Unknown step." }, { status: 404 });
const noStore = { "Cache-Control": "no-store" };

export async function GET(req: Request, { params }: Params) {
  const step = (await params).step.join("/");
  if (step === "orders") return memberProxy(req, "/account/orders");
  if (step !== "me") return unknown();
  const r = await memberProxy(req, "/account/me");
  // Being signed out is an ordinary answer, not an error in the browser's console.
  if (r.status === 401) return Response.json({ account: null }, { headers: noStore });
  return r.ok ? Response.json({ account: await r.json() }, { headers: noStore }) : r;
}

export async function POST(req: Request, { params }: Params) {
  const step = (await params).step.join("/");
  if (step === "logout") {
    await memberProxy(req, "/account/logout", { method: "POST" });
    return Response.json({ ok: true }, { headers: { ...noStore, "Set-Cookie": clearSession() } });
  }
  const body = await req.text();
  // an owner who is signed in to the dashboard may join with a sample ID
  if (step === "start" || step === "id") return agentProxy(`/account/${step}`, { method: "POST", body, headers: { ...memberHeaders(req), ...adminHeaders(req) } });
  if (["id/phone", "id/phone/state", "id/phone/open", "id/phone/photos", "text/state"].includes(step)) return agentProxy(`/account/${step}`, { method: "POST", body, headers: callerHeaders(req) });
  if (["code", "verify", "addresses"].includes(step)) return memberProxy(req, `/account/${step}`, { method: "POST", body });
  if (!["login", "join", "password"].includes(step)) return unknown();
  try {
    const r = await agentFetch(`/account/${step}`, { method: "POST", cache: "no-store", headers: { ...memberHeaders(req), "Content-Type": "application/json" }, body });
    const { token, ...d } = (await r.json()) as { token?: string; [k: string]: unknown };
    return Response.json(d, { status: r.status, headers: { ...noStore, ...(r.ok && token ? { "Set-Cookie": setSession(token) } : {}) } });
  } catch {
    return Response.json({ message: "Couldn't reach Val just now. Try again in a moment." }, { status: 502 });
  }
}
