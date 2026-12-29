"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowUp, Check, Hand, Mic, Minus, Phone, RotateCcw } from "lucide-react";
import { CallRepButton } from "@/components/CallRepButton";
import { useCall } from "@/components/useCall";
import { ensureGuest } from "@/lib/guest";
import { sentenceSplitter, speechChunks, useVoice, type Spoken } from "./voice";
import { liveSupported, useLiveVoice } from "./live";
import { PERSONA, SUBSCRIBE, bundleFor, byId, cardBrand, everyLabel, facts, money } from "@/lib/data";
import { chooseSubscribe } from "@/lib/subscriptions";
import { canAdd, stockLabel } from "@/lib/stock";
import type { ValEvent, Pick } from "@/lib/agent/events";
import { ValAvatar } from "@/components/brand";
import { ProductArt } from "@/components/ProductArt";
import { ProductPrice } from "./Price";
import { useShop } from "./ShopState";
import { useSession, useMember } from "@/lib/session";
import { bumpCart, flyToCart, press, reducedMotion, sleep } from "./motion";
import { useValPointer } from "@/components/ValPointer";

type CheckoutPlan = Omit<Extract<ValEvent, { t: "checkout" }>, "t">;


type Part = { k: "text"; text: string } | { k: "products"; picks: Pick[] } | { k: "status"; id: string; text: string } | { k: "call"; id: string; text: string };
// `key`: a live-voice message whose words are still being transcribed (filled in when they arrive)
type UiMsg = { from: "member"; text: string; key?: string } | { from: "val"; parts: Part[] };
type CartEvent = Extract<ValEvent, { t: "cart" }>;
/** Which voice method members get (VAL_VOICE on the server; ?voice=openai|deepgram overrides it here for testing). */
type VoiceMethod = "openai" | "deepgram";

/** How a spoken turn is marked in the chat's transcript (the agent's VOICE_PREFIX). */
const VOICE_MARK = "[spoken]";

/** Strips the odd bit of markdown the model may still send; the window shows plain text. */
const plain = (s: string) => s.replace(/\*\*(.+?)\*\*/g, "$1").replace(/^#+\s*/gm, "");

/* ---------------------------------------------------------------- cards */

function PickCard({ id, reason }: { id: string; reason: string }) {
  const { lines, add } = useShop();
  const p = byId(id);
  const inCart = lines.some((l) => l.id === id);
  const b = bundleFor(p);
  return (
    <article data-pick-card={p.id} className="grid grid-cols-[64px_1fr] gap-3 rounded-none border border-[var(--color-hairline)] bg-[var(--color-canvas)] p-2.5">
      <Link data-pick-art={p.id} href={`/shop/${p.id}`} className="aspect-square overflow-hidden rounded-none" aria-label={`View ${p.name}`}>
        <ProductArt category={p.category} brand={p.brand} image={p.image} className="size-full" />
      </Link>
      <div className="min-w-0">
        <Link href={`/shop/${p.id}`} className="block text-[14px] font-medium leading-snug hover:underline">
          {p.name}
        </Link>
        <p className="text-[12px] text-[var(--color-muted)]">
          {facts(cardBrand(p), p.strain_type, p.potency.split(" · ")[0], p.format)}
        </p>
        <p className="mt-1 text-[13px] leading-snug text-[var(--color-ivory)]/85">{reason}</p>
        {!canAdd(p) && <p className="mt-1 text-[12px] font-medium text-[var(--color-clay)]">{stockLabel(p)}</p>}
        <div className="mt-2 flex items-end justify-between gap-2">
          <ProductPrice p={p} size={15} />
          {inCart ? (
            <span className="inline-flex items-center gap-1 text-[13px] text-[var(--color-muted)]">
              <Check size={14} className="text-[var(--color-brass)]" aria-hidden /> In cart
            </span>
          ) : canAdd(p) ? (
            <button
              data-pick-add={p.id}
              className="btn btn-sm btn-outline h-8"
              onClick={(e) => {
                const art = e.currentTarget.closest("article")?.querySelector("[data-pick-art]") ?? null;
                flyToCart(art).then(() => add(p.id, 1, false));
              }}
              aria-label={`Add ${p.name} to cart`}
            >
              Add
            </button>
          ) : null}
        </div>
        {b && <p className="mt-1.5 text-[12px] text-[var(--color-brass)]">Bundle: {b.min_qty} or more at {money(b.price_each)} each</p>}
      </div>
    </article>
  );
}

function StatusLine({ id, text }: { id: string; text: string }) {
  const p = byId(id);
  return (
    <p className="chat-part mt-2 flex items-center gap-2.5 text-[13px] text-[var(--color-muted)]">
      <span data-status-art={id} className="size-8 shrink-0 overflow-hidden rounded-none border border-[var(--color-hairline)]">
        <ProductArt category={p.category} brand={p.brand} image={p.image} className="size-full" />
      </span>
      <Check size={14} className="shrink-0 text-[var(--color-brass)]" aria-hidden />
      {text}
    </p>
  );
}

/** A call Val placed for them, kept up to date with what the phone service reports. */
function CallLine({ id, text }: { id: string; text: string }) {
  const now = useCall(id);
  return (
    <p className="chat-part mt-2 flex items-center gap-2.5 text-[13px] text-[var(--color-muted)]" role="status" data-call-status={now?.status ?? "calling"}>
      <span className="grid size-8 shrink-0 place-items-center rounded-full bg-[var(--color-copper)] text-white">
        <Phone size={14} strokeWidth={1.6} aria-hidden className={now?.done ? "" : "animate-pulse"} />
      </span>
      {now?.message ?? text}
    </p>
  );
}

/* ---------------------------------------------------------------- window */

export function ValChat() {
  const me = useMember();
  const { chatOpen, setChatOpen, lines, add, setQty, remove, setCartOpen } = useShop();
  const router = useRouter();
  const session = useSession();
  const memberRef = useRef(session.member);
  memberRef.current = session.member;
  /** A guest's cart id, so a call they ask Val for is tied to their cart. */
  const guestId = async () => (memberRef.current ? undefined : (await ensureGuest())?.id);
  const end = useRef<HTMLLIElement>(null);
  const panel = useRef<HTMLElement>(null);
  const sendBtn = useRef<HTMLButtonElement>(null);

  // Everything said in this window comes from the agent; nothing is scripted here.
  const [msgs, setMsgs] = useState<UiMsg[]>([]);
  const history = useRef<unknown[]>([]);
  const [chips, setChips] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState("");
  const [unavailable, setUnavailable] = useState(false);
  const started = useRef(false);
  const abort = useRef<AbortController | null>(null);
  const linesRef = useRef(lines);
  // Voice mode: the member talks, Val answers out loud and then listens again.
  const [voiceMode, setVoiceMode] = useState(false);
  const voiceOn = useRef(false);
  // Val's own cursor, for the clicks she makes on the member's behalf
  const pointer = useValPointer(() => {
    const s = sendBtn.current?.getBoundingClientRect();
    return s ? { x: s.left - 160, y: s.top - 40 } : { x: window.innerWidth - 200, y: window.innerHeight - 160 };
  });
  const sendRef = useRef<(input: { message: string; channel?: "chat" | "voice" }) => void>(() => {});
  // What the member said while Val was still mid-reply (they talked over her): sent when her turn ends.
  const [pendingVoice, setPendingVoice] = useState<string | null>(null);
  const voice = useVoice({
    onInterim: (t) => setDraft(t),
    onFinal: (t) => sendRef.current({ message: t, channel: "voice" }),
  });

  // Voice mode has two methods. "openai" (default): GPT live, one live connection (live.ts).
  // "deepgram": the original, Deepgram listening and speaking with Claude writing the reply (voice.ts).
  const [voiceMethod, setVoiceMethod] = useState<VoiceMethod>("deepgram");
  const methodRef = useRef<VoiceMethod>("deepgram");
  methodRef.current = voiceMethod;
  useEffect(() => {
    const forced = new URLSearchParams(window.location.search).get("voice");
    if (forced === "openai" || forced === "deepgram") return setVoiceMethod(forced);
    fetch("/api/val/voice/mode", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((b: { mode?: string } | null) => b?.mode === "openai" && setVoiceMethod("openai"))
      .catch(() => {});
  }, []);
  const live = useLiveVoice({
    onMemberStart: (key) => {
      liveTurn.current.flush();
      liveBubble.current = false;
      setChips([]);
      setMsgs((m) => [...m, { from: "member", text: "…", key }]);
    },
    onMemberText: (key, text) => {
      if (text) liveTurn.current.user = text;
      setMsgs((m) =>
        text
          ? m.map((x) => (x.from === "member" && x.key === key ? { from: "member", text } : x))
          : m.filter((x) => !(x.from === "member" && x.key === key)),
      );
    },
    onValStart: () => (liveNewPara.current = true),
    onValText: (d) => {
      if (!d) return;
      liveTurn.current.val += d;
      liveAppend(d);
    },
    onValDone: () => {},
    onTool: async ({ name, arguments: args }) => {
      const r = await fetch("/api/val/voice/tool", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          arguments: args,
          cart: linesRef.current.map(({ id, qty }) => ({ id, qty })),
          guest: await guestId(),
        }),
      });
      const b = (await r.json()) as { output: string; events: ValEvent[] };
      for (const e of b.events ?? []) applyLive(e);
      return { output: b.output };
    },
    onError: (message) => {
      liveNewPara.current = true;
      liveAppend(message);
    },
  });
  // The Val message the live voice is writing into: one per member turn, created when she first says or shows something.
  const liveBubble = useRef(false);
  const liveNewPara = useRef(true);
  // What was said in the current live turn, kept in the chat's transcript so typed chat (Claude) carries on from it.
  const liveTurn = useRef({
    user: "",
    val: "",
    flush() {
      const val = this.val.trim();
      if (val) history.current = [...history.current, { role: "user", content: `${VOICE_MARK} ${this.user || "…"}` }, { role: "assistant", content: val }];
      this.user = "";
      this.val = "";
    },
  });
  const ensureLiveBubble = () => {
    if (liveBubble.current) return;
    liveBubble.current = true;
    setMsgs((m) => [...m, { from: "val", parts: [] }]);
  };
  const liveAppend = (t: string) => {
    ensureLiveBubble();
    const fresh = liveNewPara.current;
    liveNewPara.current = false;
    patchVal((parts) => {
      const last = parts[parts.length - 1];
      if (!fresh && last?.k === "text") return [...parts.slice(0, -1), { k: "text", text: last.text + t }];
      return [...parts, { k: "text", text: t.trimStart() }];
    });
  };
  /** A page event from one of Val's tools during the live voice: the same cards, cart moves and checkout as typed chat. */
  const liveQueue = useRef(Promise.resolve());
  const applyLive = (e: ValEvent) => {
    const later = (fn: () => Promise<void> | void) => (liveQueue.current = liveQueue.current.then(fn).catch(() => {}));
    switch (e.t) {
      case "products":
        ensureLiveBubble();
        liveNewPara.current = true;
        patchVal((parts) => [...parts, { k: "products", picks: e.picks }]);
        break;
      case "cart": {
        ensureLiveBubble();
        liveNewPara.current = true;
        patchVal((parts) => [...parts, { k: "status", id: e.id, text: cartLabel(e) }]);
        later(() => moveCart(e));
        break;
      }
      case "subscribe":
        ensureLiveBubble();
        liveNewPara.current = true;
        later(() => {
          chooseSubscribe(e.weeks);
          patchVal((parts) => [...parts, ...subscribeLine(e.weeks)]);
          bumpCart();
        });
        break;
      case "call":
        ensureLiveBubble();
        liveNewPara.current = true;
        patchVal((parts) => [...parts, { k: "call", id: e.id, text: e.text }]);
        break;
      case "chips":
        setChips(e.items);
        break;
      case "checkout": {
        const { t: _t, ...plan } = e;
        void _t;
        later(() => goCheckout(memberRef.current ? plan : { ...plan, pay: false }, true));
        break;
      }
    }
  };
  useEffect(() => {
    if (busy || !pendingVoice) return;
    setPendingVoice(null);
    sendRef.current({ message: pendingVoice, channel: "voice" });
  }, [busy, pendingVoice]);
  linesRef.current = lines;

  // keep the window mounted for its exit animation
  const [mounted, setMounted] = useState(chatOpen);
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    if (chatOpen) {
      setMounted(true);
      setLeaving(false);
    } else if (mounted) {
      setLeaving(true);
      const id = setTimeout(() => {
        setMounted(false);
        setLeaving(false);
      }, 220);
      return () => clearTimeout(id);
    }
  }, [chatOpen, mounted]);

  useEffect(() => {
    if (chatOpen) end.current?.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [chatOpen, mounted, msgs]);

  useEffect(() => {
    if (!chatOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setChatOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [chatOpen, setChatOpen]);

  useEffect(() => () => abort.current?.abort(), []);

  /** Edits the Val message currently being written (always the last one while streaming). */
  const patchVal = useCallback((fn: (parts: Part[]) => Part[]) => {
    setMsgs((ms) => {
      const last = ms[ms.length - 1];
      if (last?.from !== "val") return ms;
      return [...ms.slice(0, -1), { ...last, parts: fn(last.parts) }];
    });
  }, []);

  const cartLabel = (e: CartEvent) => {
    const name = byId(e.id).name;
    return e.op === "add" ? `Added ${name}${e.qty > 1 ? ` × ${e.qty}` : ""}` : e.op === "set" ? `${name} set to ${e.qty}` : `Removed ${name}`;
  };

  /** Val switched Subscribe & Save on or off: say so in the chat, with a picture from the cart. */
  const subscribeLine = (weeks: number | null): Part[] => {
    const id = linesRef.current[0]?.id;
    return id ? [{ k: "status", id, text: weeks ? `Subscribe & Save on · ${everyLabel(weeks).toLowerCase()} · ${SUBSCRIBE.pct}% off` : "Subscribe & Save off" }] : [];
  };

  /** A cart move Val made, animated from her card (or status line) into the cart. */
  async function moveCart(e: CartEvent) {
    await sleep(60); // let the status line render before flying from it
    if (e.op === "add") {
      const root = panel.current;
      const card = root ? [...root.querySelectorAll(`[data-pick-card="${e.id}"]`)].pop() : null;
      const from = card?.querySelector("[data-pick-art]") ?? (root ? [...root.querySelectorAll(`[data-status-art="${e.id}"]`)].pop() : null);
      press(root?.querySelector(`[data-pick-add="${e.id}"]`) ?? card ?? null);
      await flyToCart(from ?? null);
      add(e.id, e.qty, false);
      if (reducedMotion()) bumpCart();
    } else if (e.op === "set") {
      setQty(e.id, e.qty);
      bumpCart();
    } else {
      remove(e.id);
      bumpCart();
    }
  }

  /** Val takes the member to checkout with her cursor; the checkout page finishes the job. */
  async function goCheckout(plan: CheckoutPlan, spoken: boolean, beforeLeaving?: () => void) {
    // Let the member read (or hear) Val's reply before she acts on it.
    await sleep(spoken ? 500 : 1800);
    // the checkout page picks this up and finishes the job with Val's cursor
    try {
      sessionStorage.setItem("club-autopilot", JSON.stringify(plan));
    } catch {}
    setCartOpen(true);
    await sleep(900);
    // the checkout button that's on screen (phones show a compact one)
    const review =
      Array.from(document.querySelectorAll<HTMLElement>("[data-review-order]")).find((el) => el.offsetParent) ??
      document.getElementById("review-order");
    await pointer.api.moveTo(review, plan.pay ? "Heading to checkout" : memberRef.current ? "Reviewing your order" : "Taking you to checkout");
    await pointer.api.click(review); // the link itself goes to /checkout
    beforeLeaving?.();
    router.push("/checkout");
  }

  /** One turn with the agent: a typed message, or an action (opening the chat, asking for a person). */
  async function send(input: { message: string; channel?: "chat" | "voice" } | { action: "start" }) {
    const said = "message" in input ? input.message.trim() : "";
    if ("message" in input && !said) return;
    // Live voice on: something typed or a tapped chip goes to her live, and she answers it out loud.
    if (live.active() && "message" in input) {
      liveTurn.current.flush();
      liveTurn.current.user = said;
      liveBubble.current = false;
      setDraft("");
      setChips([]);
      setMsgs((m) => [...m, { from: "member", text: said }]);
      live.sendText(said);
      return;
    }
    if (busy) {
      if ("message" in input && input.channel === "voice") setPendingVoice(said);
      return;
    }
    if (voiceOn.current) voice.unlock(); // a tapped chip or Send counts as the tap iOS wants
    setBusy(true);
    setDraft("");
    setChips([]);
    setMsgs((m) => [...m, ...(said ? [{ from: "member" as const, text: said }] : []), { from: "val", parts: [] }]);

    // Animations run one after another, in the order the agent acted.
    let queue = Promise.resolve();
    const later = (fn: () => Promise<void> | void) => {
      queue = queue.then(fn).catch(() => {});
    };
    let checkout = null as CheckoutPlan | null; // assigned inside handle()
    let finished: unknown[] | null = null;
    let nextChips: string[] = [];
    // In voice mode each finished sentence is spoken while the rest is still streaming in, and its
    // words type out as she says them. Everything shown goes through the queue then, so cards and
    // cart moves land in step with her voice. Typed chat shows text the moment it arrives.
    const speak = voiceOn.current && methodRef.current === "deepgram";
    const turnId = speak ? voice.turn() : 0; // talking over her works from now until her reply is over
    const split = sentenceSplitter({ keepSpace: true });
    const cutsBefore = voice.cuts();
    let spoke = false;
    let lastAction = ""; // spoken if Val acts without saying anything
    let newPara = true;
    const show = (fn: () => void) => (speak ? later(fn) : fn());
    const appendText = (t: string) => {
      if (!t) return;
      const fresh = newPara;
      newPara = false;
      patchVal((parts) => {
        const last = parts[parts.length - 1];
        if (!fresh && last?.k === "text") return [...parts.slice(0, -1), { k: "text", text: last.text + t }];
        return [...parts, { k: "text", text: t.trimStart() }];
      });
    };
    /** Types a sentence out over the time she takes to say it; the rest lands at once if she stops early. */
    const typeAlong = async (t: string, spoken: Spoken) => {
      const ms = await spoken.started;
      let over = false;
      spoken.ended.then(() => (over = true));
      if (!ms || reducedMotion()) return appendText(t);
      const STEP = 40;
      const per = Math.max(1, Math.ceil(t.length / Math.max(1, (ms * 0.9) / STEP)));
      for (let i = 0; i < t.length; i += per) {
        if (over) return appendText(t.slice(i));
        appendText(t.slice(i, i + per));
        await sleep(STEP);
      }
    };
    /** One sentence of a spoken reply: say it (unless the member cut her off) and type it along.
     * A long one goes in pieces so every word is said. */
    const sayLine = (t: string) => {
      if (!t.trim()) return;
      for (const piece of speechChunks(t)) {
        const spoken = voice.cuts() === cutsBefore ? voice.say(piece) : null;
        later(() => (spoken ? typeAlong(piece, spoken) : appendText(piece)));
      }
    };
    const breakPara = () => {
      if (speak) sayLine(split.flush());
      show(() => (newPara = true));
    };

    const handle = (e: ValEvent) => {
      switch (e.t) {
        case "turn":
          breakPara();
          break;
        case "text":
          if (speak) {
            if (e.d.trim()) spoke = true;
            split.push(e.d).forEach(sayLine);
          } else appendText(e.d);
          break;
        case "say":
          // a sentence that ends just before a tool call has no space after it yet: say it now
          if (speak) sayLine(split.flush());
          break;
        case "products":
          breakPara();
          show(() => patchVal((parts) => [...parts, { k: "products", picks: e.picks }]));
          break;
        case "cart": {
          const label = cartLabel(e);
          breakPara();
          show(() => patchVal((parts) => [...parts, { k: "status", id: e.id, text: label }]));
          lastAction = label;
          later(() => moveCart(e));
          break;
        }
        case "subscribe":
          breakPara();
          later(() => {
            chooseSubscribe(e.weeks);
            patchVal((parts) => [...parts, ...subscribeLine(e.weeks)]);
            bumpCart();
          });
          break;
        case "call":
          breakPara();
          show(() => patchVal((parts) => [...parts, { k: "call", id: e.id, text: e.text }]));
          break;
        case "chips":
          nextChips = e.items; // shown once the turn is over
          break;
        case "checkout": {
          const { t: _t, ...plan } = e;
          void _t;
          checkout = plan;
          break;
        }
        case "done":
          finished = e.messages;
          break;
        case "error":
          breakPara();
          if (speak) {
            // said aloud like everything else she shows
            show(() => (newPara = true));
            sayLine(e.message);
            show(() => (newPara = true));
          } else show(() => patchVal((parts) => [...parts, { k: "text", text: e.message }]));
          break;
      }
    };

    try {
      abort.current = new AbortController();
      const res = await fetch("/api/val", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          history: history.current,
          ...input,
          cart: linesRef.current.map(({ id, qty }) => ({ id, qty })),
          guest: "message" in input ? await guestId() : undefined,
        }),
        signal: abort.current.signal,
      });

      if (!res.ok || !res.body) {
        const body = (await res.json().catch(() => null)) as { message?: string } | null;
        setUnavailable(true);
        handle({ t: "error", message: body?.message ?? `The concierge service returned ${res.status}.` });
      } else {
        setUnavailable(false);
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          let nl: number;
          while ((nl = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (line) handle(JSON.parse(line) as ValEvent);
          }
        }
      }
    } catch (err) {
      if ((err as Error).name !== "AbortError") handle({ t: "error", message: (err as Error).message });
    }

    if (speak) sayLine(split.flush());
    if (speak && !spoke && lastAction && voice.cuts() === cutsBefore) voice.say(`${lastAction}.`);

    // The transcript is append-only: exactly what the agent returned for this turn.
    if (finished) history.current = [...history.current, ...(finished as unknown[])];

    await queue;
    // drop an empty trailing bubble (e.g. after an error with no text)
    setMsgs((ms) => (ms[ms.length - 1]?.from === "val" && (ms[ms.length - 1] as { parts: Part[] }).parts.length === 0 ? ms.slice(0, -1) : ms));
    if (speak) await voice.finished();
    if (speak) voice.endTurn(turnId);
    if (nextChips.length) setChips(nextChips);
    let plan = checkout as CheckoutPlan | null;
    // Only a member can be checked out by Val; a guest is taken to checkout to join first.
    if (plan && !memberRef.current) plan = { ...plan, pay: false };
    if (plan) {
      await goCheckout(plan, speak, () => setBusy(false));
      return;
    }
    setBusy(false);
    // a moment for iOS to hand the audio session back from playback to the mic
    // (not if they talked over her: she's already listening, or their words are about to be sent)
    if (speak && voiceOn.current && !voice.isListening() && voice.cuts() === cutsBefore) {
      await sleep(300);
      if (voiceOn.current && !voice.isListening()) voice.listen(false);
    }
  }
  sendRef.current = send;

  const voiceOff = () => {
    voiceOn.current = false;
    setVoiceMode(false);
    voice.stopAll();
    if (live.active()) {
      live.stop();
      liveTurn.current.flush();
    }
    setDraft("");
  };
  const isLive = voiceMethod === "openai";
  const voiceSupported = isLive ? liveSupported() : voice.supported;
  /** What was said in the window so far, so the live voice carries on from it. */
  const transcript = () =>
    msgs
      .map((m) => (m.from === "member" ? { from: "member", text: m.text } : { from: "val", text: m.parts.map((p) => (p.k === "text" ? p.text : "")).join(" ").trim() }))
      .filter((m) => m.text && m.text !== "…")
      .slice(-16);
  /**
   * Two separate buttons, so a tap always means one thing however fast they come:
   * the mic by the message box turns voice mode on and off; the hand in the header cuts Val off.
   */
  const toggleVoice = () => {
    if (isLive) {
      if (!liveSupported()) return liveAppend("Voice isn't available in this browser. Try Safari or Chrome; typing works here.");
      if (voiceOn.current) return voiceOff();
      if (busy) return; // let the typed reply finish first
      voiceOn.current = true;
      setVoiceMode(true);
      liveBubble.current = false;
      void live
        .start({ transcript: transcript() })
        .then((ok) => !ok && voiceOff());
      return;
    }
    if (!voice.supported) return voice.explain();
    // no voice.unlock() here: audio starting with the mic makes iOS stop listening (see voice.ts)
    if (voiceOn.current) return voiceOff();
    voiceOn.current = true;
    setVoiceMode(true);
    if (!busy) voice.listen(true);
  };
  const lastInterrupt = useRef(0);
  /** Stop Val mid-sentence and listen. Does nothing unless she is actually talking; repeat taps are ignored. */
  const interrupt = () => {
    const now = Date.now();
    if (now - lastInterrupt.current < 800) return;
    if (isLive) {
      if (live.state !== "speaking") return;
      lastInterrupt.current = now;
      return live.interrupt();
    }
    if (!voiceOn.current || !voice.isSpeaking() || voice.isListening()) return;
    lastInterrupt.current = now;
    voice.listen(true);
  };
  /** "Tap to keep talking", after a long silence or when iOS wants a fresh tap. */
  const resumeListening = () => {
    if (voiceOn.current && !busy && !voice.isListening()) voice.listen(true);
  };
  // The first tap anywhere (opening the chat, usually) lets Val's voice play later on iOS.
  // Taps that start the mic are skipped: audio starting with the mic stops it on iOS.
  const unlock = voice.unlock;
  useEffect(() => {
    const onTap = (e: Event) => {
      if ((e.target as Element | null)?.closest?.("[data-voice-mic]")) return;
      unlock();
    };
    document.addEventListener("pointerdown", onTap, true);
    return () => document.removeEventListener("pointerdown", onTap, true);
  }, [unlock]);
  const [showDebug, setShowDebug] = useState(false);
  useEffect(() => setShowDebug(new URLSearchParams(window.location.search).has("voicedebug")), []);

  // Closing the window ends voice mode.
  useEffect(() => {
    if (!chatOpen && voiceOn.current) voiceOff();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatOpen]);

  const reset = () => {
    voiceOff();
    abort.current?.abort();
    history.current = [];
    setMsgs([]);
    setChips([]);
    setBusy(false);
    started.current = false;
  };

  // Her opening line is the same one the bubble over the launcher shows, so tapping it picks
  // up exactly where she left off. It goes into the transcript so the agent knows she said it.
  const greeting = session.member
    ? `Hi ${me.first}, it's ${PERSONA.name}. Tell me what tonight looks like and I'll have the right thing at your door.`
    : `Hi, I'm ${PERSONA.name}. Tell me what tonight looks like and I'll help you find just the right thing.`;
  useEffect(() => {
    if (chatOpen && !busy && !started.current && history.current.length === 0) {
      started.current = true;
      history.current = [
        { role: "user", content: "[chat opened]" },
        { role: "assistant", content: greeting },
      ];
      setMsgs([{ from: "val", parts: [{ k: "text", text: greeting }] }]);
      setChips(["A calm night in", "Something for friends", "Help me sleep", "What's popular?"]);
    }
  }, [chatOpen, busy, greeting]);

  const micLabel = !voiceSupported ? "Voice isn't available in this browser" : voiceMode ? "Turn voice off" : "Talk by voice";
  const canInterrupt = voiceMode && (isLive ? live.state === "speaking" : voice.state === "speaking");
  const listening = isLive ? voiceMode && live.state === "listening" : voice.state === "listening";
  const last = msgs[msgs.length - 1];
  const thinking = busy && last?.from === "val" && last.parts.length === 0;
  // What Val is really doing. By voice: "Speaking" only while her audio is playing, "Thinking" while a
  // reply is being worked out or her next sentence is loading. "Typing" is only for the text chat.
  const status =
    isLive && voiceMode
      ? live.state === "connecting" ? "Connecting…"
        : live.state === "speaking" ? "Speaking…"
        : live.state === "thinking" ? "Thinking…"
        : "Listening…"
    : voice.state === "listening" ? "Listening…"
    : voice.audible ? "Speaking…"
    : voiceMode && (busy || voice.state === "speaking") ? "Thinking…"
    : voiceMode && voice.state === "paused" ? "Tap the mic to talk"
    : busy ? "Typing…"
    : unavailable ? "Not connected"
    : `${PERSONA.role} · Available now`;

  return (
    <>
      {pointer.node}

      {/* Bottom right: a real person stacked above Val. Both step aside while the chat is open. */}
      <div className={`fixed inset-x-3 bottom-[max(12px,env(safe-area-inset-bottom))] z-40 flex flex-row gap-2 sm:inset-x-auto sm:right-5 sm:bottom-5 sm:flex-col sm:items-stretch sm:gap-3 ${mounted ? "pointer-events-none" : ""}`}>
      <CallRepButton hidden={mounted} />
      <button
        onClick={() => setChatOpen(true)}
        aria-hidden={mounted}
        tabIndex={mounted ? -1 : 0}
        className={`launcher-ring group relative flex h-[52px] flex-1 origin-bottom-right items-center justify-center gap-2.5 border border-[var(--color-hairline-strong)] bg-[var(--color-raised)] px-3 shadow-[var(--shadow-float)] transition-[transform,opacity,box-shadow] ease-[var(--ease-out)] hover:-translate-y-0.5 active:scale-95 sm:h-auto sm:flex-none sm:justify-start sm:gap-3.5 sm:rounded-none sm:py-2 sm:pr-6 sm:pl-2 ${
          mounted ? "pointer-events-none scale-50 opacity-0 duration-200" : "scale-100 opacity-100 delay-150 duration-500"
        }`}
        aria-label={`Ask ${PERSONA.name}, your concierge`}
      >
        <span className="sm:hidden" aria-hidden>
          <ValAvatar size={30} status />
        </span>
        <span className="text-[14px] font-medium sm:hidden">Ask {PERSONA.name}</span>
        <span className="hidden sm:block">
          <ValAvatar size={44} status />
        </span>
        <span className="hidden text-left sm:block">
          <span className="display block text-[19px] leading-none">Ask {PERSONA.name}</span>
          <span className="mt-1 block text-[12px] text-[var(--color-muted)]">Your concierge</span>
        </span>
      </button>
      </div>

      {mounted && (
        <section
          role="dialog"
          aria-label={`Conversation with ${PERSONA.name}`}
          data-leaving={leaving}
          ref={panel}
          className="chat-window fixed inset-x-0 bottom-0 z-40 flex h-[88dvh] flex-col overflow-hidden rounded-t-none border border-[var(--color-hairline-strong)] bg-[var(--color-raised)] shadow-[var(--shadow-float)] sm:inset-x-auto sm:right-5 sm:bottom-5 sm:h-[min(720px,calc(100dvh-110px))] sm:w-[420px] sm:rounded-none"
        >
          <header className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--color-hairline)] px-4 py-3">
            <div className="flex items-center gap-3">
              <span className="avatar-pop">
                <ValAvatar size={40} status />
              </span>
              <div className="chat-part" style={{ animationDelay: "160ms" }}>
                <h2 className="display text-[22px] leading-none">{PERSONA.name}</h2>
                <p className="mt-1 text-[12px] text-[var(--color-muted)]">
                  {status}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-0.5">
              <button className="icon-btn" onClick={reset} aria-label="New conversation" title="New conversation">
                <RotateCcw size={16} strokeWidth={1.6} />
              </button>
              {voiceMode && (
                <button
                  className={`icon-btn ${canInterrupt ? "text-[var(--color-clay)]" : "opacity-40"}`}
                  onClick={interrupt}
                  data-voice-mic
                  aria-disabled={!canInterrupt}
                  aria-label={`Interrupt ${PERSONA.name}`}
                  title={canInterrupt ? `Interrupt ${PERSONA.name}` : `${PERSONA.name} isn't talking`}
                >
                  <Hand size={17} strokeWidth={1.6} />
                </button>
              )}
              <button className="icon-btn" onClick={() => setChatOpen(false)} aria-label="Minimize chat" autoFocus>
                <Minus size={18} />
              </button>
            </div>
          </header>

          <ol className="flex-1 space-y-5 overflow-y-auto px-4 pt-5 pb-6" aria-live="polite">
            <li className="text-center text-[12px] text-[var(--color-faint)]">Today</li>
            {msgs.map((m, i) => {
              const style = { animationDelay: "0ms" };
              if (m.from === "val" && m.parts.length === 0) return null;
              if (m.from === "member") {
                return (
                  <li key={i} className="chat-part flex justify-end" style={style}>
                    <p className="max-w-[82%] rounded-none rounded-br-[4px] bg-[var(--color-raised-2)] px-3.5 py-2.5 text-[14px] leading-relaxed">{m.text}</p>
                  </li>
                );
              }
              if (m.parts.length === 0) return null;
              return (
                <li key={i} className="chat-part flex gap-2.5" style={style}>
                  <ValAvatar size={26} />
                  <div className="min-w-0 flex-1">
                    <p className="sr-only">{PERSONA.name} says</p>
                    {m.parts.map((part, j) =>
                      part.k === "text" ? (
                        <p key={j} className={`text-[14px] leading-relaxed text-[var(--color-ivory)]/92 ${j > 0 ? "mt-2.5" : ""}`}>
                          {plain(part.text)}
                        </p>
                      ) : part.k === "products" ? (
                        <div key={j} className="chat-part mt-3 grid gap-2">
                          {part.picks.map((pk) => (
                            <PickCard key={pk.id} {...pk} />
                          ))}
                        </div>
                      ) : part.k === "call" ? (
                        <CallLine key={j} id={part.id} text={part.text} />
                      ) : (
                        <StatusLine key={j} id={part.id} text={part.text} />
                      ),
                    )}
                  </div>
                </li>
              );
            })}
            {thinking && (
              <li className="chat-part flex items-center gap-2.5">
                <ValAvatar size={26} />
                <span className="inline-flex h-8 items-center gap-1 rounded-full bg-[var(--color-raised-2)] px-3" aria-label={`${PERSONA.name} is ${voiceMode ? "thinking" : "typing"}`}>
                  {[0, 1, 2].map((d) => (
                    <span key={d} className="typing-dot size-1.5 rounded-full bg-[var(--color-muted)]" style={{ animationDelay: `${d * 160}ms` }} />
                  ))}
                </span>
              </li>
            )}
            <li ref={end} aria-hidden />
          </ol>

          <div className="chat-part shrink-0 border-t border-[var(--color-hairline)] px-4 pt-3 pb-4" style={{ animationDelay: "380ms" }}>
            {voiceMode && !busy && voice.state === "paused" && (
              <button
                type="button"
                onClick={resumeListening}
                data-voice-resume
                data-voice-mic
                className="mb-3 flex w-full items-center justify-center gap-2.5 border border-[var(--color-brass)] bg-[var(--color-brass)]/10 py-2.5 text-[14px] font-medium"
              >
                <Mic size={16} strokeWidth={1.6} aria-hidden /> Tap to keep talking
              </button>
            )}
            {showDebug && voice.debug && <p className="mb-2 font-mono text-[11px] text-[var(--color-faint)]">mic: {voice.debug}</p>}
            {voice.notice && (
              <p role="status" className="mb-3 text-[13px] leading-snug text-[var(--color-clay)]">
                {voice.notice}
              </p>
            )}
            {chips.length > 0 && (
              <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-3" role="list" aria-label="Suggested replies">
                {chips.map((c, i) => (
                  <button
                    key={c}
                    role="listitem"
                    className="chip chat-part h-8 text-[13px]"
                    style={{ animationDelay: `${i * 60}ms` }}
                    onClick={() => send({ message: c })}
                    disabled={busy}
                  >
                    {c}
                  </button>
                ))}
              </div>
            )}
            <form
              className="flex items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                send({ message: draft });
              }}
            >
              <label htmlFor="msg" className="sr-only">
                Message {PERSONA.name}
              </label>
              <textarea
                id="msg"
                rows={1}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    send({ message: draft });
                  }
                }}
                placeholder={listening ? "Listening… just start talking" : busy ? `${PERSONA.name} is on it…` : `Tell ${PERSONA.name} what you're after…`}
                className="field min-h-[46px] resize-none py-3 text-[15px] leading-snug"
              />
              <button
                type="button"
                className={`btn btn-outline relative size-[46px] shrink-0 p-0 ${voiceMode ? "border-[var(--color-brass)] bg-[var(--color-brass)] text-[var(--color-on-brass)]" : ""} ${voiceSupported ? "" : "opacity-45"}`}
                onClick={toggleVoice}
                data-voice-mic
                aria-disabled={!voiceSupported}
                aria-pressed={voiceMode}
                aria-label={micLabel}
                title={micLabel}
              >
                {listening && <span className="voice-ring pointer-events-none absolute inset-0 rounded-[inherit]" aria-hidden />}
                <Mic size={18} strokeWidth={1.6} />
              </button>
              <button ref={sendBtn} className="btn btn-primary size-[46px] shrink-0 p-0" aria-label="Send message" disabled={busy || !draft.trim()}>
                <ArrowUp size={19} />
              </button>
            </form>
          </div>
        </section>
      )}
    </>
  );
}
