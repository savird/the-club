// The driver page's map: the drive between two points, or where an address is. For signed-in drivers only.
import { agentFetch } from "@/lib/agent/upstream";
import { driverHeaders } from "@/lib/driver/session";
import type { LatLng } from "@/lib/geo";
import { geocode, road } from "@/lib/roads";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const point = (s: string | null): LatLng | null => {
  const [lat, lng, ...rest] = (s ?? "").split(",").map((x) => (x.trim() ? Number(x) : NaN));
  return !rest.length && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? [lat, lng] : null;
};
const answer = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(req: Request) {
  const me = await agentFetch("/driver/roster", { headers: driverHeaders(req), cache: "no-store" }).catch(() => null);
  if (!me?.ok) return answer({ message: "Sign in to drive." }, me?.status === 401 ? 401 : 502);
  const q = new URL(req.url).searchParams;
  const line = (q.get("find") ?? "").trim().slice(0, 200);
  if (line) return answer({ at: await geocode(line).catch(() => null) });
  const from = point(q.get("from")), to = point(q.get("to"));
  if (!from || !to) return answer({ message: "Where from, and where to?" }, 400);
  return answer({ road: await road(from, to) });
}
