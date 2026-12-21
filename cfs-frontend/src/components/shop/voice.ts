"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/*
 * Voice mode for Val. Deepgram only, no other voices or transcribers:
 * Listening: the page records what was said and /api/val/stt has Deepgram transcribe it. A turn
 *   ends after a pause (PAUSE_MS, long enough to take a breath mid-thought).
 * Speaking: /api/val/tts, Deepgram's Sienna voice. The first sentence streams so she starts on the
 *   first bytes; the next ones are fetched ahead while she speaks. A sentence that fails is tried
 *   once more, then skipped (its words still show in the chat).
 * Loudness: her voice plays through gain + compressor + limiter, so it's louder and every sentence is
 *   the same level. On iPad/iPhone (where that chain could silence her) the server boosts it instead
 *   (/api/val/tts ?loud=1, about -14 LUFS), and the mic stays open while she talks so the
 *   member can interrupt (iOS plays her a little quieter then; ?nobargein turns that off).
 * Interrupting: while she talks, the mic listens for the member (barge-in, see watchBargeIn). Only
 *   sustained, speech-shaped sound clearly above her own echo cuts her off. Everything she was going
 *   to say still shows in the chat. Also on iPad/iPhone (see iosBargeIn); the hand button works
 *   everywhere.
 *
 * What makes it hold up over a whole conversation:
 *  - unlock() runs inside the member's first tap on the page (opening the chat), never the mic tap.
 *    iPad and iPhone Safari only let a page play sound it started from a tap, so one audio element
 *    is "blessed" there and reused for every sentence.
 *  - A listen that hears nothing quietly starts again, a few times; after a long silence, or when
 *    the browser wants a fresh tap, the state becomes "paused" and the chat asks for a tap.
 *  - Errors are reported in plain words (mic blocked, no microphone).
 */

/** Recording plus Deepgram transcription: the only way Val listens. */
const canRecord = () =>
  typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia && typeof window !== "undefined" && typeof window.MediaRecorder !== "undefined";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const NO_VOICE = "Voice isn't available in this browser. Try Safari or Chrome; typing works here.";
const RECORD_TYPES = ["audio/mp4", "audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"];
/** Longest single message when recording. */
const MAX_CLIP_MS = 30_000;

type Mic = { stream: MediaStream; ctx: AudioContext; analyser: AnalyserNode };

export type VoiceState = "idle" | "listening" | "speaking" | "paused";

/** What say() hands back: when the sentence starts playing (with roughly how long it lasts, 0 if
 * it was cut off before it played) and when it is over. Lets the chat type the words in time with her voice. */
export type Spoken = { started: Promise<number>; ended: Promise<void> };

type Clip = {
  text: string;
  audio?: Promise<Blob | null>;
  abort?: AbortController;
  start: (ms: number) => void;
  end: () => void;
} & Spoken;

function clip(text: string): Clip {
  let start!: (ms: number) => void;
  let end!: () => void;
  const started = new Promise<number>((r) => (start = r));
  const ended = new Promise<void>((r) => (end = r));
  return { text, started, ended, start, end: () => (start(0), end()) };
}

/** What gets read aloud: the words as shown, minus markdown marks and symbols a voice would read literally. */
export const speakable = (text: string) =>
  text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1") // [label](link) -> label
    .replace(/https?:\/\/\S+/g, "the link")
    .replace(/[*_`#>|~]+/g, " ")
    .replace(/^\s*[-•]\s+/gm, "")
    .replace(/\s*(→|->)\s*/g, ", then ")
    .replace(/\s+/g, " ")
    .trim();
/** Longest piece sent to the voice at once (the server reads at most 800 characters). */
const MAX_SPOKEN = 260;
/** Splits a long sentence at commas, semicolons or spaces so every word is said, none cut off. */
export function speechChunks(text: string): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > MAX_SPOKEN) {
    const head = rest.slice(0, MAX_SPOKEN);
    let at = Math.max(head.lastIndexOf(", "), head.lastIndexOf("; "), head.lastIndexOf(": "));
    if (at < MAX_SPOKEN / 3) at = head.lastIndexOf(" ");
    if (at < 1) at = MAX_SPOKEN - 1;
    out.push(rest.slice(0, at + 1));
    rest = rest.slice(at + 1);
  }
  if (rest) out.push(rest);
  return out;
}
/** iPad/iPhone get her voice pre-boosted by the server (see /api/val/tts ?loud=1): the page can't boost it there. */
const ttsUrl = (text: string) => `/api/val/tts?text=${encodeURIComponent(speakable(text))}${isIOS() ? "&loud=1" : ""}`;
/** About how long a sentence takes to say, when the audio can't tell us yet (streamed). */
const estimateMs = (text: string) => Math.max(600, text.length * 55);

/** Barge-in: how long the member must keep talking over Val before she stops. */
const BARGE_MS = 350;
/** ...at least this loud (RMS of the echo-cancelled mic)... */
const BARGE_MIN_RMS = 0.025;
/** ...and this many times louder than what the mic hears of Val herself. */
const BARGE_OVER_ECHO = 3;
/** Share of the sound that must sit in the speech band (BARGE_LO_HZ–BARGE_HI_HZ): rules out thumps and hiss.
 * The band starts low enough to include a deep voice's fundamental (about 85–180 Hz). */
const BARGE_SPEECH_SHARE = 0.55;
const BARGE_LO_HZ = 90;
const BARGE_HI_HZ = 4000;
/** Ignore the mic this long after each sentence starts, while echo cancellation catches up. */
const BARGE_GUARD_MS = 250;
/** Ignore the mic this long after the member touches the screen or a key: the tap itself is a loud click. */
const TOUCH_GUARD_MS = 600;
/** Speech is tonal (energy in a few harmonics); a tap, knock or rustle is flat, like noise. Above this
 * spectral flatness (0 = pure tone, 1 = white noise) a moment doesn't count as the member talking. */
const BARGE_MAX_FLATNESS = 0.45;

const isIOS = () => {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  return /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
};

/**
 * Talking over her on iPad/iPhone. On by default. The cost: keeping the mic open while she talks
 * makes iOS play her through its call mode, which is a little quieter (the server boost, ?loud=1,
 * makes up most of it). Turn it off with ?nobargein in the address, or for everyone with
 * NEXT_PUBLIC_NORA_IOS_BARGEIN=0 (the hand button still interrupts).
 */
const iosBargeIn = () =>
  process.env.NEXT_PUBLIC_NORA_IOS_BARGEIN !== "0" && !(typeof location !== "undefined" && /[?&]nobargein\b/.test(location.search));
/** Whether the mic listens for the member while Val talks on this device. */
const canBargeIn = () => !isIOS() || iosBargeIn();

/**
 * How long a pause ends the member's turn. Long enough to take a breath and keep going; raise it if
 * people still get cut off mid-thought. Setting: NEXT_PUBLIC_NORA_PAUSE_MS (default 1800).
 */
const PAUSE_MS = Number(process.env.NEXT_PUBLIC_NORA_PAUSE_MS) || 1800;

/** Val's voice goes through gain, compression and a limiter: louder, and even from sentence to sentence.
 * Measured on Sienna: about -12.7 LUFS, the same as iPad/iPhone get from the server (/api/val/tts ?loud=1),
 * and as loud as before; the limiter now keeps peaks under 0 dBFS (they used to go slightly over). */
const BOOST = { pre: 2, threshold: -20, ratio: 4, post: 1.3, limit: -6 };
/** How long to wait for any speech before trying again. */
const NOTHING_MS = 8000;
/** Empty listens in a row before pausing (about half a minute of silence). */
const MAX_EMPTY = 3;

// 0.05s of silence, played inside the member's tap to unlock audio on iOS.
const SILENT_WAV =
  "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQQAAACAgICA";

const ERRORS = {
  "not-allowed": "The microphone is blocked. Allow it for this site in your browser settings, then tap the mic.",
  "audio-capture": "No microphone was found.",
};

export function useVoice({ onInterim, onFinal }: { onInterim: (text: string) => void; onFinal: (text: string) => void }) {
  const [supported, setSupported] = useState(false);
  const [state, setState] = useState<VoiceState>("idle");
  const [notice, setNotice] = useState("");
  // Sound is actually coming out right now: true from the clip's first frame until it ends or is cut.
  // "speaking" (the state) also covers fetching a sentence and the gaps between sentences.
  const [audible, setAudible] = useState(false);
  const quietTimer = useRef<number | undefined>(undefined);
  const heard = (on: boolean) => {
    window.clearTimeout(quietTimer.current);
    // a short hold between back-to-back sentences, so the label doesn't flicker on every clip change
    if (on) setAudible(true);
    else quietTimer.current = window.setTimeout(() => setAudible(false), 350);
  };
  const queue = useRef<Clip[]>([]);
  const running = useRef(false);
  const release = useRef<(() => void) | null>(null); // ends the clip that is playing now
  const waiters = useRef<(() => void)[]>([]);
  const cb = useRef({ onInterim, onFinal });
  cb.current = { onInterim, onFinal };
  const player = useRef<HTMLAudioElement | null>(null); // one element plays every sentence
  const empty = useRef(0); // empty listens in a row
  const [debug, setDebug] = useState(""); // last recognition outcome, shown with ?voicedebug
  const timers = useRef<number[]>([]);

  // recording mode: the mic stays open for the whole voice session (no tap needed between turns)
  const mic = useRef<Mic | null>(null);
  const recording = useRef<{ end: (how: "keep" | "empty" | "cancel") => void } | null>(null);
  const cutCount = useRef(0); // goes up every time she is cut off
  const voiceSession = useRef(false); // listening has started and stopAll hasn't ended it
  const barge = useRef<number | null>(null); // the barge-in watcher's timer
  const clipStartedAt = useRef(0);
  const turnOn = useRef(false); // a spoken reply is under way, pauses between her sentences included
  const turnId = useRef(0); // which reply turnOn belongs to
  const boost = useRef<AudioContext | null>(null); // the loudness chain her voice plays through
  const herLevel = useRef<AnalyserNode | null>(null); // how loud she is coming out right now (desktop)
  const touchedAt = useRef(0); // last tap, click or key press (see TOUCH_GUARD_MS)

  useEffect(() => {
    const touched = () => (touchedAt.current = Date.now());
    const opts = { capture: true, passive: true };
    for (const t of ["pointerdown", "touchstart", "keydown", "wheel"]) document.addEventListener(t, touched, opts);
    return () => {
      for (const t of ["pointerdown", "touchstart", "keydown", "wheel"]) document.removeEventListener(t, touched, opts);
    };
  }, []);

  useEffect(() => setSupported(canRecord()), []);

  /** Tapping the mic where voice can't work: say why instead of doing nothing. */
  const explain = useCallback(() => setNotice(NO_VOICE), []);

  const closeMic = () => {
    mic.current?.stream.getTracks().forEach((t) => t.stop());
    mic.current?.ctx.close().catch(() => {});
    mic.current = null;
  };

  const clearTimers = () => {
    timers.current.forEach((t) => window.clearTimeout(t));
    timers.current = [];
  };

  const getPlayer = () => {
    if (!player.current) {
      const el = new Audio();
      el.setAttribute("playsinline", "");
      el.preload = "auto";
      player.current = el;
    }
    return player.current;
  };

  /**
   * Runs her voice through gain + compressor + limiter (about 5.5 dB louder, no clipping, no quiet
   * sentences). Set up inside a tap, and only once the audio context is running: after this the
   * element plays only through it. Not on iPad/iPhone, where it would risk silencing her.
   */
  const boostPlayer = (el: HTMLAudioElement) => {
    if (boost.current || isIOS()) return;
    try {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AC();
      boost.current = ctx;
      ctx.resume().then(
        () => {
          if (ctx.state !== "running") return void (boost.current = null);
          const pre = ctx.createGain();
          pre.gain.value = BOOST.pre;
          const comp = ctx.createDynamicsCompressor();
          comp.threshold.value = BOOST.threshold;
          comp.knee.value = 10;
          comp.ratio.value = BOOST.ratio;
          comp.attack.value = 0.003;
          comp.release.value = 0.25;
          const post = ctx.createGain();
          post.gain.value = BOOST.post;
          const limiter = ctx.createDynamicsCompressor();
          limiter.threshold.value = BOOST.limit;
          limiter.knee.value = 0;
          limiter.ratio.value = 20;
          limiter.attack.value = 0.001;
          limiter.release.value = 0.1;
          ctx.createMediaElementSource(el).connect(pre).connect(comp).connect(post).connect(limiter).connect(ctx.destination);
          const tap = ctx.createAnalyser(); // lets barge-in tell her echo from the member (see watchBargeIn)
          tap.fftSize = 1024;
          limiter.connect(tap);
          herLevel.current = tap;
        },
        () => (boost.current = null),
      );
    } catch {
      boost.current = null;
    }
  };

  /** Call inside the member's tap: lets later sentences play on iPad and iPhone. */
  const unlock = useCallback(() => {
    const el = getPlayer();
    boostPlayer(el);
    // never while she's talking: swapping in the silent clip would cut her sentence off
    if (!el.dataset.unlocked && !running.current && (el.paused || el.src === SILENT_WAV)) {
      el.src = SILENT_WAV;
      el.play().then(() => (el.dataset.unlocked = "1")).catch(() => {});
    }
  }, []);

  // Each sentence is fetched whole as soon as it is queued next.
  const prep = (c: Clip | undefined) => {
    if (!c || c.audio) return;
    c.abort = new AbortController();
    c.audio = fetch(ttsUrl(c.text), { signal: c.abort.signal })
      .then((r) => (r.ok ? r.blob() : null))
      .then((b) => (b && b.size > 0 ? b : null))
      .catch(() => null);
  };

  /** The mic, opened with echo cancellation (shared with recording mode). Needs an earlier tap. */
  const openMic = async (): Promise<Mic> => {
    if (mic.current && mic.current.stream.active && mic.current.ctx.state !== "closed") return mic.current;
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = mic.current?.ctx && mic.current.ctx.state !== "closed" ? mic.current.ctx : new AC();
    ctx.resume().catch(() => {});
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    ctx.createMediaStreamSource(stream).connect(analyser);
    mic.current = { stream, ctx, analyser };
    return mic.current;
  };

  const stopBargeIn = () => {
    if (barge.current != null) window.clearInterval(barge.current);
    barge.current = null;
  };

  /**
   * While Val talks, cut her off only when it's clearly the member talking: speech-shaped sound,
   * well above the echo of her own voice, held for BARGE_MS. Then listen to what they're saying.
   */
  const watchBargeIn = () => {
    if (barge.current != null || !canBargeIn() || !voiceSession.current || !canRecord() || recording.current) return;
    barge.current = -1; // opening
    openMic().then(
      (m) => {
        if (barge.current !== -1 || (!running.current && !turnOn.current) || recording.current)
          return void (barge.current === -1 && (barge.current = null));
        const wave = new Float32Array(m.analyser.fftSize);
        const freq = new Float32Array(m.analyser.frequencyBinCount);
        const hz = m.ctx.sampleRate / m.analyser.fftSize;
        const lo = Math.floor(BARGE_LO_HZ / hz);
        const hi = Math.ceil(BARGE_HI_HZ / hz);
        const echo: number[] = []; // recent mic levels that weren't the member: her echo plus the room
        // How much of her voice leaks into the mic (mic level / her output level), learned while it's
        // only her. Expected echo then follows how loud she is at each moment, so a loud speaker or
        // weak echo cancellation doesn't let her cut herself off.
        const leak: number[] = [];
        const outHist: number[] = []; // her level over the last 150 ms (the echo arrives a little late)
        const outWave = new Float32Array(1024);
        let loud = 0; // ms of member-like sound in a row
        let quiet = 0;
        let peak = 0;
        const debugOn = typeof location !== "undefined" && location.search.includes("voicedebug");
        let lastDebug = 0;
        barge.current = window.setInterval(() => {
          // keeps watching through the pauses while she looks things up, until her turn is over
          if ((!running.current && !turnOn.current) || recording.current) return stopBargeIn();
          const now = Date.now();
          m.analyser.getFloatTimeDomainData(wave);
          let sum = 0;
          for (let i = 0; i < wave.length; i++) sum += wave[i] * wave[i];
          const rms = Math.sqrt(sum / wave.length);
          m.analyser.getFloatFrequencyData(freq);
          let all = 0;
          let band = 0;
          let logSum = 0; // for the flatness of the speech band
          for (let i = 1; i < freq.length; i++) {
            const p = Math.pow(10, freq[i] / 10);
            all += p;
            if (i >= lo && i <= hi) {
              band += p;
              logSum += (freq[i] / 10) * Math.LN10;
            }
          }
          const share = all > 0 ? band / all : 0;
          const bins = hi - lo + 1;
          const flatness = band > 0 ? Math.exp(logSum / bins) / (band / bins) : 1;
          let out = 0;
          const tap = herLevel.current;
          if (tap) {
            tap.getFloatTimeDomainData(outWave);
            let o = 0;
            for (let i = 0; i < outWave.length; i++) o += outWave[i] * outWave[i];
            outHist.push(Math.sqrt(o / outWave.length));
            if (outHist.length > 3) outHist.shift();
            out = Math.max(...outHist);
          }
          const pct = (xs: number[], at: number, none: number) => {
            if (!xs.length) return none;
            const sorted = [...xs].sort((a, b) => a - b);
            return sorted[Math.floor(sorted.length * at)];
          };
          // With her output to compare against (desktop), `echo` is just the room: sampled while she's
          // silent, median, so it doesn't stay high into her pauses or soak up a member's first words.
          // Without it (iPad/iPhone), it is everything that wasn't the member, as before.
          const echoLevel = pct(echo, tap ? 0.5 : 0.9, 0.01);
          // the median: a member speaking softly over her (below the bar) for a moment barely moves it
          const herEcho = pct(leak, 0.5, 0) * out; // what the mic should hear of her right now
          const bar = Math.max(BARGE_MIN_RMS, echoLevel * BARGE_OVER_ECHO, herEcho * BARGE_OVER_ECHO);
          const notMember = () => {
            if (!tap || out < 0.01) echo.push(rms);
            if (echo.length > 30) echo.shift(); // the last 1.5 s
            if (out > 0.02) {
              leak.push(rms / out);
              if (leak.length > 60) leak.shift();
            }
          };
          if (debugOn && now - lastDebug > 400) {
            lastDebug = now;
            setDebug(`barge · mic ${rms.toFixed(3)} · bar ${bar.toFixed(3)} · speech ${(share * 100) | 0}% · flat ${flatness.toFixed(2)} · peak ${peak.toFixed(3)}`);
          }
          // The member just touched the screen (or a key): that click isn't them talking. Start over,
          // and keep it out of the echo estimate too.
          if (now - touchedAt.current < TOUCH_GUARD_MS) {
            loud = 0;
            quiet = 0;
            return;
          }
          // Still learning how much of her leaks into the mic (she's audible, too few samples yet): the
          // same as her first moments below. Covers a sentence that opens with a breath of silence.
          const learning = !!tap && out > 0.02 && leak.length < 4;
          if ((learning || now - clipStartedAt.current < BARGE_GUARD_MS) && loud === 0) {
            // her first moments: never a barge-in, but a sample of how loud her echo is, so a loud room
            // or weak echo cancellation raises the bar from the start instead of cutting her off.
            // Not if the member was already talking as she started (loud > 0): that's them, keep counting.
            notMember();
            return;
          }
          if (rms > bar && share > BARGE_SPEECH_SHARE && flatness < BARGE_MAX_FLATNESS) {
            loud += 50;
            quiet = 0;
            peak = Math.max(peak, rms);
          } else {
            notMember();
            quiet += 50;
            if (quiet > 150) loud = 0; // a word's gaps are fine, a real pause starts over
          }
          if (loud >= BARGE_MS) {
            stopBargeIn();
            setDebug(`barge-in · mic ${peak.toFixed(3)} over ${bar.toFixed(3)} · speech ${(share * 100) | 0}%`);
            empty.current = 0;
            listenRef.current(false); // stops her and listens
          }
        }, 50);
      },
      () => {
        barge.current = null; // no mic: tapping still interrupts
      },
    );
  };

  const run = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    // iPad/iPhone turn playback down while a mic is open: let go of it until she's done (listen reopens it)
    if (!canBargeIn()) mic.current?.stream.getTracks().forEach((t) => t.stop());
    while (queue.current.length) {
      const c = queue.current[0];
      prep(queue.current[1]); // fetch the next two while this one plays
      prep(queue.current[2]);
      setState("speaking");
      // Fetched ahead and ready: play that. Otherwise stream it, so she starts on the first bytes.
      let src = "";
      let blob = false;
      // iPad/iPhone: the whole (boosted) sentence, played from memory. Safari can't stream WAV, and
      // measured in WebKit a streamed MP3 didn't start any sooner than a whole clip anyway.
      if (isIOS()) {
        prep(c);
        const whole = await c.audio;
        if (queue.current[0] !== c) continue; // cut off while loading
        if (whole) {
          src = URL.createObjectURL(whole);
          blob = true;
        }
      } else if (c.audio) {
        const ready = await Promise.race([c.audio, sleep(150).then(() => undefined)]);
        if (queue.current[0] !== c) continue; // cut off while loading
        if (ready) {
          src = URL.createObjectURL(ready);
          blob = true;
        } else c.abort?.abort();
      }
      if (!src) src = ttsUrl(c.text);
      const el = getPlayer();
      if (boost.current && boost.current.state !== "running") await boost.current.resume().catch(() => {});
      const play = (from: string) => new Promise<boolean>((done) => {
        el.src = from;
        let began = false;
        release.current = () => done(true);
        el.onplaying = () => {
          if (began) return;
          began = true;
          heard(true);
          clipStartedAt.current = Date.now();
          c.start(Number.isFinite(el.duration) && el.duration > 0 ? el.duration * 1000 : estimateMs(c.text));
          watchBargeIn();
        };
        el.onended = () => done(true);
        el.onerror = () => done(began);
        el.play().catch(() => done(false));
      });
      let played = await play(src);
      heard(false);
      // A hiccup: fetch the sentence whole and try again, up to three more times, so every line
      // that shows in the chat is also said. Skipped only if the voice is really down.
      for (let tries = 0; !played && tries < 3 && queue.current[0] === c; tries++) {
        if (tries) await sleep(400 * tries);
        const again = await fetch(ttsUrl(c.text)).then((r) => (r.ok ? r.blob() : null)).catch(() => null);
        if (queue.current[0] !== c) break;
        if (!again || again.size === 0) continue;
        const url = URL.createObjectURL(again);
        played = await play(url);
        heard(false);
        URL.revokeObjectURL(url);
      }
      el.onplaying = el.onended = el.onerror = null;
      if (blob) URL.revokeObjectURL(src);
      release.current = null;
      c.end();
      if (queue.current[0] === c) queue.current.shift();
    }
    running.current = false;
    if (!turnOn.current) stopBargeIn();
    setState((s) => (s === "speaking" ? "idle" : s));
    waiters.current.splice(0).forEach((f) => f());
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the helpers only touch refs
  }, []);

  const stopListening = useCallback(() => {
    clearTimers();
    recording.current?.end("cancel");
    setState((s) => (s === "listening" || s === "paused" ? "idle" : s));
  }, []);

  const stopSpeaking = useCallback(() => {
    // a cut-off also counts in the pauses of a reply, so the rest of it isn't spoken after all
    if (running.current || queue.current.length || turnOn.current) cutCount.current++;
    stopBargeIn();
    for (const c of queue.current) {
      c.abort?.abort();
      c.end();
    }
    queue.current = [];
    // leave the tap's silent unlock clip alone so iOS keeps the element blessed
    if (player.current && player.current.src !== SILENT_WAV) player.current.pause();
    release.current?.();
    heard(false);
  }, []);

  /**
   * Listen for one thing said. `fromTap`: called inside the member's tap (resets the silence count).
   * Ends after a short silence and hands the words to onFinal; hearing nothing, it tries again.
   */
  /** What to do after a listen that heard nothing: try again, or wait for a tap after a long silence. */
  const nothingHeard = () => {
    if (++empty.current >= MAX_EMPTY) {
      setState("paused");
      return;
    }
    setState("listening");
    timers.current.push(window.setTimeout(() => listenRef.current(false), 250));
  };

  /** Recording mode: record until a short silence, then have the server transcribe it. */
  const listenRecorded = useCallback(
    (fromTap: boolean) => {
      if (fromTap) empty.current = 0;
      stopSpeaking();
      clearTimers();
      recording.current?.end("cancel");
      setNotice("");
      setState("listening");
      const began = Date.now();

      // The audio context must be created and resumed inside the tap on iOS.
      let ctx = mic.current?.ctx;
      if (!ctx || ctx.state === "closed") {
        const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        ctx = new AC();
      }
      ctx.resume().catch(() => {});
      const audioCtx = ctx;

      let cancelled = false;
      recording.current = { end: () => (cancelled = true) }; // until the mic is open

      const open: Promise<Mic> =
        mic.current && mic.current.stream.active
          ? Promise.resolve(mic.current)
          : navigator.mediaDevices
              .getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
              .then((stream) => {
                const analyser = audioCtx.createAnalyser();
                analyser.fftSize = 1024;
                audioCtx.createMediaStreamSource(stream).connect(analyser);
                mic.current = { stream, ctx: audioCtx, analyser };
                return mic.current;
              });

      open.then(
        (m) => {
          if (cancelled) return;
          const type = RECORD_TYPES.find((t) => MediaRecorder.isTypeSupported?.(t));
          const recorder = new MediaRecorder(m.stream, type ? { mimeType: type } : undefined);
          const chunks: Blob[] = [];
          recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);

          const buf = new Float32Array(m.analyser.fftSize);
          let floor = 0.004; // room noise, learned in the first moments
          let spoke = false;
          let lastLoud = 0;
          const started = Date.now();
          let finished = false;

          const end = (how: "keep" | "empty" | "cancel") => {
            if (finished) return;
            finished = true;
            window.clearInterval(tick);
            if (recording.current?.end === end) recording.current = null;
            recorder.onstop = async () => {
              setDebug(`record · ${Date.now() - began}ms · ${how} · ${recorder.mimeType || type || "?"}`);
              if (how === "cancel") return;
              if (how === "empty") return nothingHeard();
              cb.current.onInterim("…");
              const blob = new Blob(chunks, { type: (recorder.mimeType || type || "audio/webm").split(";")[0] });
              try {
                const r = await fetch("/api/val/stt", { method: "POST", headers: { "Content-Type": blob.type }, body: blob });
                const body = (await r.json().catch(() => ({}))) as { text?: string; message?: string };
                if (!r.ok) {
                  cb.current.onInterim("");
                  setNotice(body.message ?? "Couldn't make out the audio. Try again.");
                  setState("paused");
                  return;
                }
                const said = (body.text ?? "").trim();
                cb.current.onInterim("");
                if (!said) return nothingHeard();
                empty.current = 0;
                setState("idle");
                cb.current.onFinal(said);
              } catch {
                cb.current.onInterim("");
                setNotice("Couldn't reach the voice service. Check the connection and tap the mic.");
                setState("paused");
              }
            };
            try {
              recorder.stop();
            } catch {
              recorder.onstop?.(new Event("stop"));
            }
          };

          const tick = window.setInterval(() => {
            m.analyser.getFloatTimeDomainData(buf);
            let sum = 0;
            for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
            const rms = Math.sqrt(sum / buf.length);
            const now = Date.now();
            if (rms > Math.max(0.015, floor * 3)) {
              if (!spoke) cb.current.onInterim("Listening…");
              spoke = true;
              lastLoud = now;
            } else if (!spoke) {
              floor = floor * 0.9 + rms * 0.1;
            }
            if (spoke && now - lastLoud > PAUSE_MS) end("keep");
            else if (!spoke && now - started > NOTHING_MS) end("empty");
            else if (now - started > MAX_CLIP_MS) end("keep");
          }, 50);

          recording.current = { end };
          recorder.start(250);
        },
        (e: Error) => {
          if (cancelled) return;
          recording.current = null;
          setDebug(`record · open failed · ${e.name}`);
          setNotice(e.name === "NotAllowedError" ? ERRORS["not-allowed"] : ERRORS["audio-capture"]);
          setState("paused");
        },
      );
    },
    [stopSpeaking],
  );

  /** Listen for one thing said (recorded, transcribed by Deepgram). */
  const listen = useCallback(
    (fromTap = false) => {
      voiceSession.current = true;
      if (canRecord()) listenRecorded(fromTap);
    },
    [listenRecorded],
  );
  const listenRef = useRef(listen);
  listenRef.current = listen;

  /** Queue one sentence; it plays after the ones before it. */
  const say = useCallback(
    (text: string): Spoken => {
      const c = clip(text.trim());
      if (!speakable(c.text)) {
        c.end();
        return c;
      }
      queue.current.push(c);
      // the first one streams when it plays; fetch the next two ahead while it does
      const n = queue.current.length;
      if (n >= 2 && n <= 3) prep(c);
      run();
      return c;
    },
    [run],
  );

  /** Resolves once everything queued has been spoken (or cut off). */
  const finished = useCallback(
    () => (running.current || queue.current.length ? new Promise<void>((r) => waiters.current.push(r)) : Promise.resolve()),
    [],
  );

  /**
   * The chat says when a spoken reply starts and ends, so talking over her also works in the pauses
   * between her sentences (while she looks something up), not only while audio is playing.
   */
  const turn = useCallback(() => {
    turnOn.current = true;
    watchBargeIn();
    return ++turnId.current;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the helpers only touch refs
  }, []);
  /** Ends the reply `id` started; ignored if a newer reply has started since. */
  const endTurn = useCallback((id: number) => {
    if (id !== turnId.current) return;
    turnOn.current = false;
    if (!running.current) stopBargeIn();
  }, []);

  const stopAll = useCallback(() => {
    voiceSession.current = false;
    turnOn.current = false;
    stopListening();
    stopSpeaking();
    closeMic(); // voice mode is over: let go of the microphone
    setNotice("");
    setState("idle");
  }, [stopListening, stopSpeaking]);

  useEffect(() => stopAll, [stopAll]);

  /** Times she has been cut off so far: compare before and after to tell whether a reply was interrupted. */
  const cuts = useCallback(() => cutCount.current, []);
  /** Listening right now? */
  const isListening = useCallback(() => !!recording.current, []);
  /** Talking (or about to, with sentences queued) right now? Read from refs, so it's never a render behind. */
  const isSpeaking = useCallback(() => running.current || queue.current.length > 0, []);

  return { supported, state, audible, notice, debug, explain, listen, stopListening, say, stopSpeaking, finished, stopAll, unlock, cuts, isListening, isSpeaking, turn, endTurn };
}

/**
 * Cuts streamed text into speakable sentences. Feed it deltas with push(); it hands back
 * each sentence as soon as it ends (". ", "! ", "? "), and flush() returns the remainder.
 */
export function sentenceSplitter({ keepSpace = false } = {}) {
  let buf = "";
  return {
    push(delta: string): string[] {
      buf += delta;
      const out: string[] = [];
      // a sentence ends at . ! ? (optionally followed by a quote) and then whitespace; "3.5 g" never matches
      let m: RegExpMatchArray | null;
      while ((m = buf.match(/^([\s\S]*?(?:[.!?…]["”’)]?\s+|\n+))/))) {
        out.push(keepSpace ? m[0] : m[1].trimEnd()); // keepSpace: with the spacing after it, to show as written
        buf = buf.slice(m[0].length);
      }
      return out;
    },
    flush(): string {
      const rest = buf;
      buf = "";
      return rest;
    },
  };
}
