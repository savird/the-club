// Server-only: finding an address and the road between two points. The address is found with Esri's public geocoder
// and the roads with the public OSRM router (neither needs a key).
import type { LatLng } from "@/lib/geo";

const GEOCODE = "https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates";
const OSRM = "https://router.project-osrm.org/route/v1/driving";

export type Road = { path: LatLng[]; seconds: number; miles: number };

async function find(singleLine: string): Promise<{ at: LatLng; zip: string } | null> {
  const url = new URL(GEOCODE);
  url.search = new URLSearchParams({ f: "json", singleLine, maxLocations: "1", countryCode: "USA", location: "-112.07,33.45", outFields: "Postal" }).toString();
  const r = await fetch(url, { signal: AbortSignal.timeout(4000) });
  if (!r.ok) return null;
  const c = ((await r.json()) as { candidates?: { location: { x: number; y: number }; score: number; attributes?: { Postal?: string } }[] }).candidates?.[0];
  return c && c.score >= 80 ? { at: [c.location.y, c.location.x], zip: c.attributes?.Postal ?? "" } : null;
}

/** The address's spot. If the street isn't found in the ZIP it names, the ZIP's center instead. */
export async function geocode(line: string): Promise<LatLng | null> {
  const zip = line.match(/\b(\d{5})(?:-\d{4})?\s*$/)?.[1];
  const hit = await find(line);
  if (hit && (!zip || !hit.zip || hit.zip === zip)) return hit.at;
  return zip ? (await find(zip))?.at ?? null : null;
}

/** The drive between two points, or null if the router can't be reached. */
export async function road(a: LatLng, b: LatLng): Promise<Road | null> {
  try {
    const r = await fetch(`${OSRM}/${a[1]},${a[0]};${b[1]},${b[0]}?overview=full&geometries=geojson`, { signal: AbortSignal.timeout(5000) });
    const way = ((await r.json()) as { routes?: { duration: number; distance: number; geometry: { coordinates: [number, number][] } }[] }).routes?.[0];
    if (way?.geometry.coordinates.length) return { path: way.geometry.coordinates.map(([lng, lat]) => [lat, lng]), seconds: way.duration, miles: way.distance / 1609.34 };
  } catch {}
  return null;
}
