// The road route for the delivery maps: the driver's fixed spot -> the Club -> the member's address.
// The address is found with Esri's public geocoder and the roads with the public OSRM router
// (neither needs a key). Results are cached for a day, so each address is looked up rarely.
import { CLUB_AT, DRIVER_AT, type LatLng, type RoutePlan } from "@/lib/geo";

export const runtime = "nodejs";

const GEOCODE = "https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates";
const OSRM = "https://router.project-osrm.org/route/v1/driving";

async function find(singleLine: string): Promise<{ at: LatLng; zip: string } | null> {
  const url = new URL(GEOCODE);
  url.search = new URLSearchParams({ f: "json", singleLine, maxLocations: "1", countryCode: "USA", location: "-112.07,33.45", outFields: "Postal" }).toString();
  const r = await fetch(url, { signal: AbortSignal.timeout(4000) });
  if (!r.ok) return null;
  const c = ((await r.json()) as { candidates?: { location: { x: number; y: number }; score: number; attributes?: { Postal?: string } }[] }).candidates?.[0];
  return c && c.score >= 80 ? { at: [c.location.y, c.location.x], zip: c.attributes?.Postal ?? "" } : null;
}

/** The address's spot. If the street isn't found in the ZIP it names, the ZIP's center instead. */
async function geocode(line: string): Promise<LatLng | null> {
  const zip = line.match(/\b(\d{5})(?:-\d{4})?\s*$/)?.[1];
  const hit = await find(line);
  if (hit && (!zip || !hit.zip || hit.zip === zip)) return hit.at;
  return zip ? (await find(zip))?.at ?? null : null;
}

/** Road path between two points; a straight line if the router can't be reached. */
async function road(a: LatLng, b: LatLng): Promise<LatLng[]> {
  try {
    const r = await fetch(`${OSRM}/${a[1]},${a[0]};${b[1]},${b[0]}?overview=full&geometries=geojson`, { signal: AbortSignal.timeout(5000) });
    const d = (await r.json()) as { routes?: { geometry: { coordinates: [number, number][] } }[] };
    const pts = d.routes?.[0]?.geometry.coordinates;
    if (pts?.length) return pts.map(([lng, lat]) => [lat, lng]);
  } catch {}
  return [a, b];
}

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const to = (q.get("to") ?? "").trim().slice(0, 200);
  const lat = Number(q.get("lat")), lng = Number(q.get("lng"));
  let dest: LatLng | null = Number.isFinite(lat) && Number.isFinite(lng) && q.has("lat") && q.has("lng") ? [lat, lng] : null;
  try {
    if (!dest && to) dest = await geocode(to);
  } catch {}
  const [toClub, toMember] = await Promise.all([road(DRIVER_AT, CLUB_AT), dest ? road(CLUB_AT, dest) : Promise.resolve([])]);
  const plan: RoutePlan = { club: CLUB_AT, driver: DRIVER_AT, dest, toClub, toMember };
  return Response.json(plan, { headers: { "Cache-Control": "public, s-maxage=86400, stale-while-revalidate=604800" } });
}
