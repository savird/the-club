// Address suggestions while a member types a delivery address ("1614 ellis" -> full addresses).
// Passed on to Esri's public geocoder (no key needed), biased toward the Club in Phoenix, US only.
export const runtime = "nodejs";

const SUGGEST = "https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/suggest";
const NEAR = "-112.07,33.45"; // Phoenix: closer addresses come first

export type AddressSuggestion = { label: string; line: string };

/** "2400 E Camelback Rd, Phoenix, AZ, 85016, USA" -> label "2400 E Camelback Rd", line "2400 E Camelback Rd, Phoenix, AZ 85016" */
function tidy(text: string): AddressSuggestion | null {
  const parts = text.replace(/,\s*USA$/, "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return null;
  // join the state and ZIP without a comma, as an address is usually written
  if (parts.length >= 3 && /^\d{5}(-\d{4})?$/.test(parts[parts.length - 1]) && /^[A-Z]{2}$/.test(parts[parts.length - 2])) {
    const zip = parts.pop()!;
    parts[parts.length - 1] += ` ${zip}`;
  }
  return { label: parts[0].slice(0, 40), line: parts.join(", ").slice(0, 200) };
}

export async function GET(req: Request) {
  const q = (new URL(req.url).searchParams.get("q") ?? "").trim().slice(0, 100);
  if (q.length < 3) return Response.json({ results: [] });
  const url = new URL(SUGGEST);
  url.search = new URLSearchParams({ f: "json", text: q, location: NEAR, countryCode: "USA", category: "Address", maxSuggestions: "6" }).toString();
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(4000) });
    if (!r.ok) throw new Error(String(r.status));
    const d = (await r.json()) as { suggestions?: { text: string; isCollection?: boolean }[] };
    const results = (d.suggestions ?? [])
      .filter((s) => !s.isCollection)
      .map((s) => tidy(s.text))
      .filter((s): s is AddressSuggestion => !!s);
    return Response.json({ results }, { headers: { "Cache-Control": "public, s-maxage=86400, stale-while-revalidate=604800" } });
  } catch {
    return Response.json({ results: [], message: "Address search isn't available right now." }, { status: 502 });
  }
}
