// Every 15 minutes (Vercel Schedules, vercel.json): answer recent texts Sendblue never delivered to
// the webhook. Only Vercel's scheduler can run it: it sends CRON_SECRET as a bearer token.
import { agentFetch } from "@/lib/agent/upstream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "";
  try {
    const r = await agentFetch(`/sms/poll`, { method: "POST", headers: { "x-club-origin": host ? `https://${host}` : "" } });
    return new Response(r.body, { status: r.status, headers: { "Content-Type": "application/json" } });
  } catch {
    return Response.json({ message: "The concierge service isn't running." }, { status: 502 });
  }
}
