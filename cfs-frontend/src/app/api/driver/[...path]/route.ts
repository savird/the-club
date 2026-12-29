// The iOS driver app's calls (roster, board, delivery steps), passed to the backend's /driver API, which
// checks the driver's sign-in (the cookie from /api/driver/login). and that the path is that driver's own.
// The app lives in cfs-ios/; it only ever talks to the deployed site, never to the backend directly.
import { agentProxy } from "@/lib/agent/upstream";
import { driverHeaders } from "@/lib/driver/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const target = async (params: Promise<{ path: string[] }>) => `/driver/${(await params).path.map(encodeURIComponent).join("/")}`;

export async function GET(req: Request, { params }: { params: Promise<{ path: string[] }> }) {
  return agentProxy(await target(params), { headers: driverHeaders(req) });
}

export async function POST(req: Request, { params }: { params: Promise<{ path: string[] }> }) {
  return agentProxy(await target(params), { method: "POST", headers: driverHeaders(req), body: await req.text() });
}
