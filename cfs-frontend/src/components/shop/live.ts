"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { BOOST, louder } from "./voice";

/*
 * Val's live voice (VAL_VOICE=openai, the default): OpenAI Realtime, "GPT live".
 *
 * The page opens one WebRTC connection straight to OpenAI. The member's mic goes up, Val's voice comes
 * back, and both sides' words arrive as text events, so there is no record / transcribe / write / speak
 * round trip: she starts answering about half a second after the member stops. Talking over her cuts
 * her off (OpenAI does that on its side), and the hand button does it too.
 *
 * Our server only hands out a short-lived secret (/api/val/voice/session; the real key stays there)
 * and runs her tools (/api/val/voice/tool) with the same code the typed chat uses, so cards, cart moves
 * and checkout look the same.
 *
 * Loudness: OpenAI sends her at about -21.5 LUFS, 9 dB under the original voice, so she goes through the
 * same gain and limiter (voice.ts, louder()) and comes out at about -13.
 *
 * The original voice method (voice.ts: Deepgram listening, Claude thinking, Deepgram speaking) is still
 * there; VAL_VOICE=deepgram switches back to it. Typed chat is always Claude.
 */

export type LiveState = "off" | "connecting" | "listening" | "thinking" | "speaking";

export type LiveTool = { name: string; arguments: string };
export type LiveToolResult = { output: string };

export type LiveHandlers = {
  /** The member started talking (their words follow in onMemberText). */
  onMemberStart: (itemId: string) => void;
  /** What the member said, transcribed. Empty if nothing usable was heard. */
  onMemberText: (itemId: string, text: string) => void;
  /** Val started a new reply. */
  onValStart: () => void;
  /** More of Val's words, as she says them. */
  onValText: (delta: string) => void;
  /** Val's reply is over (said, or cut off). */
  onValDone: () => void;
  /** Val called a tool: the page runs it and returns what she gets back. */
  onTool: (call: LiveTool) => Promise<LiveToolResult>;
  onError: (message: string) => void;
};

const CALLS_URL = "https://api.openai.com/v1/realtime/calls";

/** Errors from OpenAI that only mean "nothing to cancel"; not worth showing. */
const HARMLESS = /cancel|no active response|not active|buffer.*empty/i;

export const liveSupported = () =>
  typeof window !== "undefined" && typeof window.RTCPeerConnection !== "undefined" && !!navigator.mediaDevices?.getUserMedia;

type Conn = { pc: RTCPeerConnection; dc: RTCDataChannel; mic: MediaStream; audio: HTMLAudioElement; ctx: AudioContext | null };

/** An audio context for her louder voice, made inside the member's tap. Null where there isn't one. */
function audioContext(): AudioContext | null {
  try {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AC();
    void ctx.resume().catch(() => {});
    return ctx;
  } catch {
    return null;
  }
}

/**
 * Plays the stream louder than an audio element can. The element plays her as before until her voice is
 * really coming through the louder path, and only then goes quiet, so she is never silenced where a
 * browser won't run the stream through Web Audio.
 */
function playLouder(ctx: AudioContext, stream: MediaStream, audio: HTMLAudioElement) {
  try {
    const source = ctx.createMediaStreamSource(stream);
    const out = ctx.createGain();
    out.gain.value = 0;
    louder(ctx, source, BOOST.pre).connect(out).connect(ctx.destination);
    const meter = ctx.createAnalyser();
    source.connect(meter);
    const samples = new Uint8Array(meter.fftSize);
    const timer = window.setInterval(() => {
      if (ctx.state === "closed") return window.clearInterval(timer);
      meter.getByteTimeDomainData(samples);
      if (ctx.state !== "running" || !samples.some((x) => Math.abs(x - 128) > 1)) return;
      window.clearInterval(timer);
      out.gain.value = 1;
      audio.muted = true; // still attached: Chrome only feeds Web Audio while an element plays the stream
    }, 20);
    // a phone call or another app can pause the louder path: hand her back to the element until it returns
    ctx.onstatechange = () => {
      if (out.gain.value === 1) audio.muted = ctx.state === "running";
      if (ctx.state === "suspended") void ctx.resume().catch(() => {});
    };
  } catch {
    // the element keeps playing her at her own level
  }
}

export function useLiveVoice(handlers: LiveHandlers) {
  const [state, setState] = useState<LiveState>("off");
  const conn = useRef<Conn | null>(null);
  const h = useRef(handlers);
  h.current = handlers;
  // tool calls in the reply being made, run once the reply is done
  const calls = useRef<{ call_id: string; name: string; arguments: string }[]>([]);
  const speaking = useRef(false);
  const responding = useRef(false);

  const send = useCallback((event: object) => {
    const dc = conn.current?.dc;
    if (dc?.readyState === "open") dc.send(JSON.stringify(event));
  }, []);

  const stop = useCallback(() => {
    const c = conn.current;
    conn.current = null;
    calls.current = [];
    speaking.current = false;
    responding.current = false;
    if (c) {
      try { c.dc.close(); } catch {}
      try { c.pc.close(); } catch {}
      c.mic.getTracks().forEach((t) => t.stop());
      c.audio.srcObject = null;
      c.ctx?.close().catch(() => {});
    }
    setState("off");
  }, []);

  useEffect(() => stop, [stop]);

  /** Runs the tools Val called in the reply that just finished, then lets her answer with the results. */
  const runCalls = useCallback(async () => {
    const pending = calls.current;
    calls.current = [];
    if (!pending.length) return;
    setState("thinking");
    for (const c of pending) {
      let output: string;
      try {
        output = (await h.current.onTool({ name: c.name, arguments: c.arguments })).output;
      } catch {
        output = JSON.stringify({ error: "That didn't work. Tell the shopper plainly and suggest the next step." });
      }
      if (!conn.current) return;
      send({ type: "conversation.item.create", item: { type: "function_call_output", call_id: c.call_id, output } });
    }
    send({ type: "response.create" });
  }, [send]);

  const onEvent = useCallback(
    (e: { type: string; [k: string]: unknown }) => {
      switch (e.type) {
        case "input_audio_buffer.speech_started":
          setState("listening");
          h.current.onMemberStart(String(e.item_id ?? ""));
          break;
        case "input_audio_buffer.speech_stopped":
          setState("thinking");
          break;
        case "conversation.item.input_audio_transcription.completed":
          h.current.onMemberText(String(e.item_id ?? ""), String(e.transcript ?? "").trim());
          break;
        case "conversation.item.input_audio_transcription.failed":
          h.current.onMemberText(String(e.item_id ?? ""), "");
          break;
        case "response.created":
          responding.current = true;
          h.current.onValStart();
          if (!speaking.current) setState("thinking");
          break;
        case "response.output_audio_transcript.delta":
          h.current.onValText(String(e.delta ?? ""));
          break;
        case "output_audio_buffer.started":
          speaking.current = true;
          setState("speaking");
          break;
        case "output_audio_buffer.stopped":
        case "output_audio_buffer.cleared":
          speaking.current = false;
          if (!responding.current && !calls.current.length) setState("listening");
          break;
        case "response.function_call_arguments.done":
          calls.current.push({ call_id: String(e.call_id), name: String(e.name), arguments: String(e.arguments ?? "{}") });
          break;
        case "response.done": {
          responding.current = false;
          const r = e.response as { status?: string } | undefined;
          h.current.onValDone();
          if (r?.status === "cancelled") calls.current = []; // cut off before acting
          if (calls.current.length) void runCalls();
          else if (!speaking.current) setState("listening");
          break;
        }
        case "error": {
          const msg = String((e.error as { message?: string } | undefined)?.message ?? "");
          if (msg && !HARMLESS.test(msg)) {
            console.warn("[val live]", msg);
            h.current.onError("Sorry, I lost you for a second. Say that again?");
          }
          break;
        }
      }
    },
    [runCalls],
  );

  /** Opens the live voice. `body` goes to /api/val/voice/session (account, member id, what was said so far). */
  const start = useCallback(
    async (body: object): Promise<boolean> => {
      if (conn.current) return true;
      setState("connecting");
      let mic: MediaStream | null = null;
      const ctx = audioContext(); // before anything is awaited, while this is still the member's tap
      try {
        // the mic first, inside the member's tap (iOS asks here)
        mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
        const r = await fetch("/api/val/voice/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        const s = (await r.json().catch(() => ({}))) as { value?: string; message?: string };
        if (!r.ok || !s.value) throw new Error(s.message || "Val's voice couldn't connect. Try again in a moment.");

        const pc = new RTCPeerConnection();
        const audio = new Audio();
        audio.autoplay = true;
        audio.setAttribute("playsinline", "");
        pc.ontrack = (ev) => {
          audio.srcObject = ev.streams[0];
          void audio.play().catch(() => {});
          if (ctx) playLouder(ctx, ev.streams[0], audio);
        };
        mic.getTracks().forEach((t) => pc.addTrack(t, mic!));
        const dc = pc.createDataChannel("oai-events");
        dc.onmessage = (m) => {
          try {
            onEvent(JSON.parse(m.data));
          } catch {}
        };
        dc.onopen = () => setState("listening");
        pc.onconnectionstatechange = () => {
          if (pc.connectionState === "failed" || pc.connectionState === "disconnected") {
            if (conn.current?.pc === pc) {
              h.current.onError("Val's voice dropped. Tap the mic to talk again.");
              stop();
            }
          }
        };
        conn.current = { pc, dc, mic, audio, ctx };

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        const answer = await fetch(CALLS_URL, {
          method: "POST",
          body: offer.sdp,
          headers: { Authorization: `Bearer ${s.value}`, "Content-Type": "application/sdp" },
        });
        if (!answer.ok) throw new Error("Val's voice couldn't connect. Try again in a moment.");
        await pc.setRemoteDescription({ type: "answer", sdp: await answer.text() });
        return true;
      } catch (err) {
        const e = err as Error & { name?: string };
        const message =
          e.name === "NotAllowedError" ? "The microphone is blocked. Allow it for this site, then tap the mic again."
          : e.name === "NotFoundError" ? "No microphone found."
          : e.message || "Val's voice couldn't connect. Try again in a moment.";
        if (conn.current) stop();
        else {
          mic?.getTracks().forEach((t) => t.stop());
          ctx?.close().catch(() => {});
          setState("off");
        }
        h.current.onError(message);
        return false;
      }
    },
    [onEvent, stop],
  );

  /** Cuts Val off mid-sentence; she listens again. */
  const interrupt = useCallback(() => {
    send({ type: "response.cancel" });
    send({ type: "output_audio_buffer.clear" });
  }, [send]);

  /** Something typed (or a tapped chip) while the live voice is on: she answers it out loud. */
  const sendText = useCallback(
    (text: string) => {
      if (responding.current || speaking.current) interrupt();
      send({ type: "conversation.item.create", item: { type: "message", role: "user", content: [{ type: "input_text", text }] } });
      send({ type: "response.create" });
    },
    [interrupt, send],
  );

  const active = useCallback(() => !!conn.current, []);

  return { state, start, stop, interrupt, sendText, active };
}
