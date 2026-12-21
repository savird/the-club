// The iOS driver app's calls (roster, board, delivery steps), passed to the backend's /driver API.
// Demo: drivers sign in with the team sign-in (the admin cookie, via /api/admin/login), then pick who they are.
// The app lives in cfs-ios/; it only ever talks to the deployed site, never to the backend directly.
import { denied, isAdmin } from "@/lib/admin/auth";
import { agentProxy } from "@/lib/agent/upstream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const target = async (params: Promise<{ path: string[] }>) => `/driver/${(await params).path.map(encodeURIComponent).join("/")}`;

export async function GET(req: Request, { params }: { params: Promise<{ path: string[] }> }) {
  if (!isAdmin(req)) return denied();
  return agentProxy(await target(params));
}

export async function POST(req: Request, { params }: { params: Promise<{ path: string[] }> }) {
  if (!isAdmin(req)) return denied();
  return agentProxy(await target(params), { method: "POST", body: await req.text() });
}
