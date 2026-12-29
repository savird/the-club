// Every 30 minutes (Vercel Schedules, vercel.json): check what's in stock. Does nothing unless STOCK_SOURCE
// turns a live source on. Only Vercel's scheduler can run it: it sends CRON_SECRET as a bearer token.
import { agentFetch } from "@/lib/agent/upstream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) return new Response("Unauthorized", { status: 401 });
  try {
    const r = await agentFetch("/stock/refresh", { method: "POST" });
    return new Response(r.body, { status: r.status, headers: { "Content-Type": "application/json" } });
  } catch {
    return Response.json({ message: "The backend isn't running." }, { status: 502 });
  }
}
