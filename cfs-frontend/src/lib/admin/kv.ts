// Server-only: the shared store (Upstash Redis) the shop's agent keeps carts and the call log in.
// The admin reads and writes it directly, so it doesn't depend on where the shop is hosted.
const URL_ = (process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || "").replace(/\/+$/, "");
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || "";

export const kvReady = () => !!(URL_ && TOKEN);

async function redis(cmd: (string | number)[]) {
  const r = await fetch(URL_, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(cmd.map(String)),
    cache: "no-store",
  });
  if (!r.ok) throw new Error(`Shared store: HTTP ${r.status}`);
  return ((await r.json()) as { result: unknown }).result;
}

export async function kvGet<T>(key: string): Promise<T | null> {
  const raw = await redis(["GET", key]);
  return typeof raw === "string" ? (JSON.parse(raw) as T) : null;
}

export async function kvSet(key: string, value: unknown, ttlS?: number) {
  await redis(["SET", key, JSON.stringify(value), ...(ttlS ? ["EX", ttlS] : [])]);
}

/** Many keys in one round trip. */
export async function kvMGet<T>(keys: string[]): Promise<(T | null)[]> {
  if (!keys.length) return [];
  const raw = (await redis(["MGET", ...keys])) as (string | null)[];
  return raw.map((v) => (typeof v === "string" ? (JSON.parse(v) as T) : null));
}
