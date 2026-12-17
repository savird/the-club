// Speech to text for voice mode: the page records what the member said and posts it here, and
// Deepgram transcribes it, and only Deepgram. The key stays on the server (DEEPGRAM_API_KEY).
// Low-confidence results (noise, Nora's own voice leaking in) count as silence.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BYTES = 3_000_000; // ~30s of compressed speech; Vercel's request limit is 4.5 MB
const MODEL = process.env.NORA_DEEPGRAM_STT_MODEL || "nova-3";
// Shop words Deepgram should listen for and spell the way the catalog does (bias only, never inserted).
const KEYTERMS = ["pre-roll", "pre-rolls", "vape", "vapes", "edibles", "gummy", "gummies", "concentrates", "topicals", "indica", "sativa", "THC", "CBD", "CBN", "Copperstate", "Nora"];
/** Below this, Deepgram is guessing. */
const MIN_CONFIDENCE = 0.55;

const LIMIT = 40; // clips per visitor per window
const WINDOW_MS = 10 * 60_000;
const seen = new Map<string, number[]>();

function allowed(ip: string) {
  const now = Date.now();
  const recent = (seen.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= LIMIT) return false;
  seen.set(ip, [...recent, now]);
  return true;
}

async function transcribe(audio: ArrayBuffer, type: string, key: string): Promise<string | null> {
  const qs = new URLSearchParams({ model: MODEL, language: "en", smart_format: "true", punctuate: "true" });
  KEYTERMS.forEach((k) => qs.append("keyterm", k));
  const r = await fetch(`https://api.deepgram.com/v1/listen?${qs}`, {
    method: "POST",
    headers: { Authorization: `Token ${key}`, "Content-Type": type },
    body: audio,
    signal: AbortSignal.timeout(20_000),
  });
  if (!r.ok) {
    console.error("deepgram stt failed", r.status, (await r.text().catch(() => "")).slice(0, 300));
    return null;
  }
  const body = (await r.json()) as { results?: { channels?: { alternatives?: { transcript?: string; confidence?: number }[] }[] } };
  const alt = body.results?.channels?.[0]?.alternatives?.[0];
  const text = (alt?.transcript ?? "").trim();
  if (!text || (alt?.confidence ?? 0) < MIN_CONFIDENCE) return "";
  return text;
}

export async function POST(req: Request) {
  const key = process.env.DEEPGRAM_API_KEY;
  if (!key) return Response.json({ message: "Voice transcription isn't set up (DEEPGRAM_API_KEY)." }, { status: 503 });

  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "local";
  if (!allowed(ip)) return Response.json({ message: "Too much voice input from here. Try again in a few minutes." }, { status: 429 });

  const type = (req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (!type.startsWith("audio/")) return Response.json({ message: "Expected audio." }, { status: 415 });
  const audio = await req.arrayBuffer();
  if (audio.byteLength < 500) return Response.json({ text: "" });
  if (audio.byteLength > MAX_BYTES) return Response.json({ message: "That was too long. Try a shorter message." }, { status: 413 });

  try {
    let text = await transcribe(audio, type, key);
    if (text === null) text = await transcribe(audio, type, key); // one retry on a Deepgram error
    if (text === null) return Response.json({ message: "Couldn't make out the audio. Try again." }, { status: 502 });
    return Response.json({ text }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ message: "Couldn't make out the audio. Try again." }, { status: 502 });
  }
}
