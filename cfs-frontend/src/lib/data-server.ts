// Server-only: fetches the shop's data from the backend (GET /data) and fills lib/data.ts with it.
// Kept in memory for a minute; if the backend can't be reached, the last copy keeps the shop up.
import { agentFetch } from "@/lib/agent/upstream";
import { setData, type ShopData } from "@/lib/data";

const FRESH_MS = 60_000;
let cache: { at: number; data: ShopData } | null = null;
let inflight: Promise<ShopData> | null = null;

async function fetchData(): Promise<ShopData> {
  const r = await agentFetch("/data", { cache: "no-store" });
  if (!r.ok) throw new Error(`The backend's shop data: HTTP ${r.status}`);
  return (await r.json()) as ShopData;
}

/** What every page sends to the browser: the shop's data without the long parts only a product's own page
 *  shows (its description and lab results, which that page passes along itself). */
let slim: { of: ShopData; data: ShopData } | null = null;
export function browserData(data: ShopData): ShopData {
  if (slim?.of !== data)
    slim = { of: data, data: { ...data, profiles: undefined, catalog: data.catalog.map((p) => ({ ...p, description: "", source_url: undefined })) } };
  return slim.data;
}

/** The shop's data, with every export of lib/data.ts filled in. Await it before reading them on the server. */
export async function loadData(): Promise<ShopData> {
  if (cache && Date.now() - cache.at < FRESH_MS) return cache.data;
  inflight ??= fetchData()
    .then((data) => {
      cache = { at: Date.now(), data };
      setData(data);
      return data;
    })
    .catch((e) => {
      if (cache) return cache.data; // stale beats down
      throw e;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}
