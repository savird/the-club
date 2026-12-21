// A short-lived Deepgram token, so the page can stream the member's voice straight to Deepgram
// (live transcription with turn detection, see voice.ts) without the API key ever leaving the server.
// Needs a key allowed to create tokens (Member role or higher). If it isn't, this answers 503 and the
// page falls back to recording each turn and posting it to /api/val/stt.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TTL_SECONDS = 30; // only needs to last until the connection opens

const LIMIT = 60; // tokens per visitor per window
const WINDOW_MS = 10 * 60_000;
const seen = new Map<string, number[]>();

function allowed(ip: string) {
  const now = Date.now();
  const recent = (seen.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= LIMIT) return false;
  seen.set(ip, [...recent, now]);
  return true;
}

const noStore = { "Cache-Control": "no-store" };

export async function POST(req: Request) {
  const key = process.env.DEEPGRAM_API_KEY;
  if (!key) return Response.json({ message: "Voice transcription isn't set up (DEEPGRAM_API_KEY)." }, { status: 503, headers: noStore });

  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "local";
  if (!allowed(ip)) return Response.json({ message: "Too much voice input from here. Try again in a few minutes." }, { status: 429, headers: noStore });

  try {
    const r = await fetch("https://api.deepgram.com/v1/auth/grant", {
      method: "POST",
      headers: { Authorization: `Token ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ttl_seconds: TTL_SECONDS }),
      signal: AbortSignal.timeout(5000),
    });
    const body = (await r.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; err_msg?: string };
    if (!r.ok || !body.access_token) {
      console.error("deepgram token grant failed", r.status, body.err_msg ?? "");
      return Response.json({ message: "Live transcription isn't available." }, { status: 503, headers: noStore });
    }
    return Response.json({ token: body.access_token, expires_in: body.expires_in ?? TTL_SECONDS }, { headers: noStore });
  } catch {
    return Response.json({ message: "Live transcription isn't available." }, { status: 503, headers: noStore });
  }
}
