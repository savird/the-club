// The road route for the delivery maps: the driver's fixed spot -> Val -> the member's address.
// Results are cached for a day, so each address is looked up rarely.
import { CLUB_AT, DRIVER_AT, type LatLng, type RoutePlan } from "@/lib/geo";
import { geocode, road } from "@/lib/roads";

export const runtime = "nodejs";

/** Road path between two points; a straight line if the router can't be reached. */
const path = async (a: LatLng, b: LatLng) => (await road(a, b))?.path ?? [a, b];

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const to = (q.get("to") ?? "").trim().slice(0, 200);
  const lat = Number(q.get("lat")), lng = Number(q.get("lng"));
  let dest: LatLng | null = Number.isFinite(lat) && Number.isFinite(lng) && q.has("lat") && q.has("lng") ? [lat, lng] : null;
  try {
    if (!dest && to) dest = await geocode(to);
  } catch {}
  const [toClub, toMember] = await Promise.all([path(DRIVER_AT, CLUB_AT), dest ? path(CLUB_AT, dest) : Promise.resolve([])]);
  const plan: RoutePlan = { club: CLUB_AT, driver: DRIVER_AT, dest, toClub, toMember };
  return Response.json(plan, { headers: { "Cache-Control": "public, s-maxage=86400, stale-while-revalidate=604800" } });
}
