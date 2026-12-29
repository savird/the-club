"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Phone, X } from "lucide-react";
import { useSession } from "@/lib/session";
import { cartCode, ensureGuest, type CartCode as Code } from "@/lib/guest";
import type { CallStatus } from "@/lib/agent/events";
import { useCall, type CallNow } from "./useCall";

type CallState = "idle" | "calling" | "done" | "error";

type Placed = { ok: boolean; message?: string; call?: string | null };

async function placeCall(body: { phone?: string; guest?: string }): Promise<Placed> {
  try {
    const r = await fetch("/api/call-rep", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const b = (await r.json().catch(() => ({}))) as { ok?: boolean; message?: string; call?: string | null };
    return { ok: r.ok && !!b.ok, message: b.message, call: b.call };
  } catch {
    return { ok: false };
  }
}

const TITLE: Record<CallStatus, string> = {
  calling: "Calling you now",
  ringing: "Pick up your phone",
  answered: "Finding someone",
  connected: "You’re connected",
  missed: "We’ll call you back",
  unanswered: "We’ll call you back",
  failed: "We’ll call you back",
  requested: "We’ll call you back",
};

/** (555) 123-4567 as they type. */
const formatPhone = (v: string) => {
  const d = v.replace(/\D/g, "").replace(/^1(?=\d{10})/, "").slice(0, 10);
  if (d.length < 4) return d;
  if (d.length < 7) return `(${d.slice(0, 3)}) ${d.slice(3)}`;
  return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
};

/** The call this tab last asked for. Kept through a reload: picking up on the same phone can cost the page. */
type Asked = { call: string; phone: string; at: number };
const ASKED = "val-call";
const ASKED_MS = 2 * 60 * 60_000; // as long as a cart code
/** Set when a guest leaves this screen to sign in, so it opens again, and calls them, when they're back. */
const RETURNING = "val-call-after-sign-in";
const RETURNING_MS = 10 * 60_000;

const kept = {
  get<T>(key: string): T | null {
    try {
      return JSON.parse(sessionStorage.getItem(key) ?? "null") as T | null;
    } catch {
      return null;
    }
  },
  set(key: string, v: unknown) {
    try {
      if (v === null) sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, JSON.stringify(v));
    } catch {}
  },
};

/**
 * "Speak to someone". A guest signs in (we call the number on their account) or types a number, and we call
 * it; a member is called right away. Then it shows how the call is really going, and the code they read out
 * so the team can open their cart. If nobody takes the call, their number is already in the team's queue.
 */
function CallDialog({
  state, message, now, over, phone, memberId, onCall, onAgain, onClose,
}: {
  state: CallState;
  message: string;
  now: CallNow | null;
  /** Someone took the call a while ago. We don't hear when it ends, so this no longer says they're connected. */
  over: boolean;
  phone: string;
  memberId?: string;
  onCall: (phone: string) => void;
  onAgain: () => void;
  onClose: () => void;
}) {
  const path = usePathname() || "/";
  const [typed, setTyped] = useState(phone);
  const input = useRef<HTMLInputElement>(null);
  const digits = typed.replace(/\D/g, "");
  const asking = !memberId && state !== "done";

  useEffect(() => {
    if (asking) input.current?.focus();
  }, [asking]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    // grid-cols-[minmax(0,1fr)]: the column is the screen's width, never the content's, so nothing can push the
    // dialog (and the page behind it) wider than a phone
    <div className="fixed inset-0 z-[90] grid grid-cols-[minmax(0,1fr)] place-items-end overflow-hidden overscroll-contain bg-black/45 backdrop-blur-[2px] sm:place-items-center" onClick={onClose} data-call-dialog>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="call-dialog-title"
        onClick={(e) => e.stopPropagation()}
        className="relative w-full min-w-0 max-h-[100dvh] overflow-y-auto border border-[var(--color-hairline-strong)] bg-[var(--color-raised)] px-6 pt-7 pb-[max(24px,env(safe-area-inset-bottom))] text-[var(--color-ivory)] shadow-[var(--shadow-float)] sm:max-w-[420px] sm:pb-7"
      >
        <button type="button" onClick={onClose} className="icon-btn absolute top-3 right-3" aria-label="Close">
          <X size={18} />
        </button>
        <span className="grid size-11 place-items-center rounded-full bg-[var(--color-copper)] text-white">
          <Phone size={18} strokeWidth={1.6} aria-hidden />
        </span>
        <h2 id="call-dialog-title" className="display mt-4 text-[28px] leading-tight">
          {state === "done" && !over ? TITLE[now?.status ?? "calling"] : "Speak to someone"}
        </h2>

        {asking ? (
          <>
            <p className="mt-2 text-[14px] text-[var(--color-muted)]">Please sign in or provide your phone number below</p>

            <Link
              href={`/signin?next=${encodeURIComponent(path)}`}
              onClick={() => { kept.set(RETURNING, Date.now()); onClose(); }}
              className="btn btn-primary mt-6 h-auto min-h-[46px] w-full px-4 py-3 text-center leading-snug whitespace-normal"
              data-call-signin
            >
              Sign in
            </Link>

            <div className="my-5 flex items-center gap-3 text-[12px] text-[var(--color-faint)]">
              <span className="h-px flex-1 bg-[var(--color-hairline)]" /> or <span className="h-px flex-1 bg-[var(--color-hairline)]" />
            </div>

            <form onSubmit={(e) => { e.preventDefault(); if (digits.length === 10 && state !== "calling") onCall(digits); }}>
              <label htmlFor="call-phone" className="text-[13px] text-[var(--color-muted)]">Your phone number</label>
              <div className="mt-2 flex gap-2">
                <input
                  ref={input}
                  id="call-phone"
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel-national"
                  placeholder="(602) 555-0123"
                  value={formatPhone(typed)}
                  onChange={(e) => setTyped(formatPhone(e.target.value))}
                  className="field h-[46px] min-w-0 flex-1 text-[15px]"
                />
                <button type="submit" className="btn btn-outline h-[46px] shrink-0 px-5" disabled={digits.length !== 10 || state === "calling"}>
                  {state === "calling" ? "Calling…" : "Call me"}
                </button>
              </div>
              <p className={`mt-2 text-[12px] ${state === "error" ? "text-[var(--color-clay)]" : "text-[var(--color-faint)]"}`} role="status">
                {state === "error" ? message : "US numbers only. We use it to reach you about this, nothing else."}
              </p>
            </form>
            <CartCode />
          </>
        ) : (
          <>
            <p className={`mt-2 text-[14px] ${state === "error" ? "text-[var(--color-clay)]" : "text-[var(--color-muted)]"}`} role="status" data-call-status={state === "done" ? now?.status ?? "calling" : state}>
              {over ? "Still on the phone? Read us this code." : state === "done" ? now?.message ?? message : state === "error" ? message : "Calling the number on your account."}
            </p>
            {!memberId && <p className="tnum mt-2 text-[13px] text-[var(--color-faint)]">{formatPhone(phone)}</p>}
            <CartCode memberId={memberId} />
            <button type="button" onClick={onClose} className="btn btn-primary mt-6 w-full">Back to the shop</button>
            {(state === "error" || now?.done) && (
              <button type="button" onClick={onAgain} className="btn btn-outline mt-3 w-full">
                {now?.status === "connected" ? "Call me again" : "Try the call again"}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/** What they read out so the team can open their cart. A new one takes its place when it expires. */
function CartCode({ memberId }: { memberId?: string }) {
  const [code, setCode] = useState<Code | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let stop = false;
    let timer: number | undefined;
    const load = async () => {
      window.clearTimeout(timer);
      const c = await cartCode(memberId);
      if (stop) return;
      setCode(c);
      setFailed(!c);
      timer = window.setTimeout(load, c ? Math.max(5_000, c.expires * 1000 - Date.now()) : 5_000);
    };
    load();
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, [memberId]);

  return (
    <div className="mt-5 flex items-center justify-between gap-4 border border-[var(--color-hairline-strong)] px-4 py-3 text-[13px] text-[var(--color-muted)]" data-cart-code={code?.code ?? ""}>
      <span>{failed ? "We couldn’t get your cart code. Trying again." : "Use this code for live help filling your cart"}</span>
      {code && (
        <span className="num shrink-0 text-[24px] leading-none tracking-[0.1em] text-[var(--color-ivory)]" aria-label={code.code.split("").join(" ")}>
          {code.code.slice(0, 3)} {code.code.slice(3)}
        </span>
      )}
    </div>
  );
}

/**
 * "Speak to someone": a copper button that sits beside Ask Val at the bottom right, and the screen it
 * opens. The button says how the call is going too, so the screen can be closed to keep shopping, and
 * opened again for the code. On phones it's a half-width bar like Val's.
 */
export function CallRepButton({ hidden = false }: { hidden?: boolean }) {
  const [state, setState] = useState<CallState>("idle");
  const [open, setOpen] = useState(false);
  const [callId, setCallId] = useState<string | null>(null);
  const [phone, setPhone] = useState("");
  const [message, setMessage] = useState("");
  const [quiet, setQuiet] = useState(false); // the button is back to its usual words; the screen keeps the call
  const now = useCall(callId);
  const { signedIn, ready, memberId } = useSession();

  const call = useCallback(async (digits: string) => {
    setState("calling");
    setMessage("");
    setQuiet(false);
    setPhone(digits);
    // for a guest: so the team can find their cart while they talk
    const r = await placeCall(digits ? { phone: digits, guest: (await ensureGuest())?.id } : {});
    setCallId(r.call ?? null);
    if (r.call) kept.set(ASKED, { call: r.call, phone: digits, at: Date.now() } satisfies Asked);
    setMessage(r.message ?? (r.ok ? "" : "The call couldn’t be placed. Try again shortly."));
    // a call that couldn't be placed is still logged (it has an id): the team has the number
    setState(r.ok || r.call ? "done" : "error");
  }, []);

  // whose screen this is: a new person (signed in, out, or as someone else) starts from the beginning
  const who = useRef<string | null>(null);
  useEffect(() => {
    if (!ready) return;
    const me = memberId ?? "";
    const first = who.current === null;
    if (who.current === me) return;
    who.current = me;
    const back = kept.get<number>(RETURNING);
    kept.set(RETURNING, null); // signed in, or came back without: either way it's used up
    const asked = kept.get<Asked>(ASKED);
    if (me && back && Date.now() - back < RETURNING_MS) {
      setOpen(true);
      void call("");
    } else if (first && asked && Date.now() - asked.at < ASKED_MS && !asked.phone === !!me) {
      setPhone(asked.phone);
      setCallId(asked.call);
      setQuiet(true);
      setState("done");
    } else {
      kept.set(ASKED, null);
      setCallId(null);
      setPhone("");
      setState("idle");
    }
  }, [ready, memberId, call]);

  const close = useCallback(() => setOpen(false), []);
  const press = () => {
    setOpen(true);
    if (signedIn && (state === "idle" || state === "error")) void call("");
  };
  const again = () => {
    if (signedIn) return void call("");
    setCallId(null);
    setState("idle");
  };

  // how it ended stays on the button for a moment, then it's ready again
  useEffect(() => {
    if (state !== "error" && !(state === "done" && now?.done)) return;
    const t = window.setTimeout(() => setQuiet(true), 12_000);
    return () => window.clearTimeout(t);
  }, [state, now?.done]);

  const shown = quiet && (state === "error" || !now || now.done) ? "idle" : state;
  const [title, note] =
    shown === "calling"
      ? ["Calling…", "Ringing your phone"]
      : shown === "done"
        ? [TITLE[now?.status ?? "calling"], now?.message ?? message]
        : shown === "error"
          ? ["Couldn’t call", message]
          : ["Speak to someone", signedIn ? "We’ll call your phone" : "We’ll call you"];

  // phones show one short line in the bottom bar; the title and note show from sm up
  const short = shown === "calling" ? "Calling…" : shown === "done" ? TITLE[now?.status ?? "calling"] : shown === "error" ? "Try again" : "Speak to someone";

  return (
    <>
      <button
        type="button"
        onClick={press}
        aria-hidden={hidden}
        tabIndex={hidden ? -1 : 0}
        aria-label={`${title}. ${note}`}
        aria-haspopup="dialog"
        aria-live="polite"
        data-call-rep
        className={`call-ring relative flex h-[52px] flex-1 origin-bottom-right items-center justify-center gap-2.5 bg-[var(--color-copper)] px-3 text-white shadow-[var(--shadow-float)] transition-[transform,opacity,background-color] ease-[var(--ease-out)] hover:-translate-y-0.5 hover:bg-[var(--color-copper-deep)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-copper)] active:scale-95 sm:h-auto sm:flex-none sm:justify-start sm:gap-3.5 sm:rounded-none sm:py-2 sm:pr-6 sm:pl-2 ${
          hidden ? "pointer-events-none scale-50 opacity-0 duration-200" : "scale-100 opacity-100 delay-100 duration-500"
        }`}
      >
        <span className="grid size-8 shrink-0 place-items-center rounded-full bg-white/15 ring-1 ring-white/30 sm:size-11">
          <Phone size={17} strokeWidth={1.6} aria-hidden className={shown === "calling" ? "animate-pulse" : ""} />
        </span>
        <span className="text-[14px] font-medium whitespace-nowrap sm:hidden">{short}</span>
        <span className="hidden text-left sm:block">
          <span className="display block text-[19px] leading-none">{title}</span>
          <span className="mt-1 block max-w-[34ch] text-[12px] text-white/80">{note}</span>
        </span>
      </button>
      {/* on the body, so the dock's own layer can't trap it */}
      {open && createPortal(
        <CallDialog state={state} message={message} now={now} over={quiet && now?.status === "connected"} phone={phone} memberId={signedIn ? memberId : undefined} onCall={call} onAgain={again} onClose={close} />,
        document.body,
      )}
    </>
  );
}
