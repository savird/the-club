// One sentence of Nora's reply as MP3, streamed so the <audio> element starts on the first bytes.
// Nora's voice is Deepgram's Flux "Sienna" (v2), and only that: no other voice fills in. If
// Deepgram fails twice the sentence is skipped (its words still show in the chat).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Speed 1 = natural pace; expressivity 0..1.
const VOICE = process.env.NORA_DEEPGRAM_VOICE || "flux-sienna-en";
const SPEED = process.env.NORA_DEEPGRAM_SPEED || "1";
const EXPRESSIVITY = process.env.NORA_DEEPGRAM_EXPRESSIVITY || "0";

const audioHeaders = { "Content-Type": "audio/mpeg", "Cache-Control": "no-store" };

/*
 * Loudness (?loud=1, used on iPad/iPhone, where the page can't boost her voice itself): Sienna comes
 * out of Deepgram at about -17 LUFS. Raised to the usual level for spoken audio on phones (about
 * -13.5 LUFS measured, within 1 dB of what desktop gets from the page's own boost) with a fixed gain; a look-ahead limiter keeps peaks under -1 dBFS so nothing
 * clips. It's the same Sienna audio as WAV, boosted as it streams, so she still starts on the first bytes.
 */
const LOUD_GAIN = Math.pow(10, 6 / 20);
const CEILING = Math.pow(10, -1 / 20); // -1 dBFS
const RATE = 24000; // asked of Deepgram; the WAV header's own rate wins

/** A little-endian 16-bit sample as -1..1. */
const s16 = (lo: number, hi: number) => ((((hi << 8) | lo) << 16) >> 16) / 32768;

/** Passes Deepgram's WAV header through, then boosts and limits the 16-bit samples as they arrive. */
function louder() {
  let head = new Uint8Array(0); // bytes until the samples start
  let inData = false;
  let odd: number | null = null; // a sample split across two chunks
  const ring: number[] = []; // the look-ahead window (already gained)
  let g = 1;
  let ahead = Math.round(RATE * 0.005); // 5 ms look-ahead: the gain is down before a peak arrives
  let release = Math.exp(-1 / (RATE * 0.08)); // 80 ms recovery
  const out: number[] = [];

  const push = (x: number) => {
    ring.push(x * LOUD_GAIN);
    if (ring.length <= ahead) return;
    let target = 1;
    for (const v of ring) {
      const a = Math.abs(v);
      if (a > CEILING && CEILING / a < target) target = CEILING / a;
    }
    g = target < g ? target : target - (target - g) * release; // clamp down at once, recover smoothly
    out.push((ring.shift() as number) * g);
  };
  const emit = (ctl: TransformStreamDefaultController<Uint8Array>) => {
    if (!out.length) return;
    const bytes = new Uint8Array(out.length * 2);
    const view = new DataView(bytes.buffer);
    out.forEach((y, i) => view.setInt16(i * 2, Math.max(-32768, Math.min(32767, Math.round(y * 32767))), true));
    out.length = 0;
    ctl.enqueue(bytes);
  };
  const samples = (bytes: Uint8Array, ctl: TransformStreamDefaultController<Uint8Array>) => {
    let i = 0;
    if (odd !== null && bytes.length) {
      push(s16(odd, bytes[0]));
      odd = null;
      i = 1;
    }
    for (; i + 1 < bytes.length; i += 2) push(s16(bytes[i], bytes[i + 1]));
    if (i < bytes.length) odd = bytes[i];
    emit(ctl);
  };

  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, ctl) {
      if (inData) return samples(chunk, ctl);
      const all = new Uint8Array(head.length + chunk.length);
      all.set(head);
      all.set(chunk, head.length);
      // find the "data" chunk: everything up to its 8-byte header goes out unchanged
      const view = new DataView(all.buffer, all.byteOffset, all.byteLength);
      for (let at = 12; at + 8 <= all.length; ) {
        const id = String.fromCharCode(...all.subarray(at, at + 4));
        const size = view.getUint32(at + 4, true);
        if (id === "fmt " && at + 16 <= all.length) {
          const rate = view.getUint32(at + 12, true) || RATE;
          ahead = Math.max(1, Math.round(rate * 0.005));
          release = Math.exp(-1 / (rate * 0.08));
        }
        if (id === "data") {
          ctl.enqueue(all.slice(0, at + 8));
          inData = true;
          return samples(all.subarray(at + 8), ctl);
        }
        at += 8 + size + (size & 1); // chunks are padded to an even length
      }
      head = all;
    },
    flush(ctl) {
      if (!inData) return void (head.length && ctl.enqueue(head)); // not the WAV we expected: pass it on as it came
      for (const v of ring) out.push(v * g);
      ring.length = 0;
      emit(ctl);
    },
  });
}

async function speak(text: string, key: string, signal: AbortSignal, loud = false) {
  const qs = new URLSearchParams({ model: VOICE, speed: SPEED, expressivity: EXPRESSIVITY });
  if (loud) {
    qs.set("encoding", "linear16");
    qs.set("container", "wav");
    qs.set("sample_rate", "24000");
  }
  // give up if it hasn't started answering in 8s (the audio itself streams for as long as it takes)
  const slow = new AbortController();
  const timer = setTimeout(() => slow.abort(), 8000);
  try {
    const r = await fetch(`https://api.deepgram.com/v2/speak?${qs}`, {
      method: "POST",
      headers: { Authorization: `Token ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      signal: AbortSignal.any([signal, slow.signal]),
    });
    clearTimeout(timer);
    if (r.ok && r.body) return { res: r, retry: false };
    console.error("deepgram tts failed", r.status, (await r.text().catch(() => "")).slice(0, 200));
    return { res: null, retry: r.status === 429 || r.status >= 500 };
  } catch (e) {
    clearTimeout(timer);
    if (!signal.aborted) console.error("deepgram tts error", (e as Error).message);
    return { res: null, retry: !signal.aborted };
  }
}

// GET (?text=...) so an <audio> element can stream it.
export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const text = (params.get("text") ?? "").slice(0, 800).trim();
  const loud = params.get("loud") === "1";
  if (!text) return new Response(null, { status: 204 });
  const key = process.env.DEEPGRAM_API_KEY;
  if (!key) return Response.json({ message: "Nora's voice isn't set up (DEEPGRAM_API_KEY)." }, { status: 503 });

  const first = await speak(text, key, req.signal, loud);
  let res = first.res;
  if (!res && first.retry) {
    await new Promise((r) => setTimeout(r, 300));
    ({ res } = await speak(text, key, req.signal, loud));
  }
  if (!res) return Response.json({ message: "Nora's voice is unavailable right now." }, { status: 502 });
  if (loud) return new Response(res.body!.pipeThrough(louder()), { headers: { "Content-Type": "audio/wav", "Cache-Control": "no-store" } });
  return new Response(res.body, { headers: audioHeaders });
}
