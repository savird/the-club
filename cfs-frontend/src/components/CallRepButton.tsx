"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Phone, X } from "lucide-react";
import { useSession } from "@/lib/session";
import { ensureGuest, useGuest } from "@/lib/guest";
import type { CallStatus } from "@/lib/agent/events";
import { useCall } from "./useCall";

type CallState = "idle" | "calling" | "done" | "error";

type Placed = { ok: boolean; message?: string; call?: string | null };

async function placeCall(body: { member_id?: string; phone?: string; guest?: string }): Promise<Placed> {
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

/**
 * A guest has no number on file, so "Speak to someone" asks how to reach them: sign in (we call the
 * number on their account) or type a phone number and we call that, then ring someone from the team.
 * It then follows the call. If nobody takes it, their number is already in the team's queue.
 */
function GuestCallDialog({ onClose }: { onClose: () => void }) {
  const path = usePathname() || "/";
  const [phone, setPhone] = useState("");
  const [state, setState] = useState<CallState>("idle");
  const [message, setMessage] = useState("");
  const [callId, setCallId] = useState<string | null>(null);
  const now = useCall(callId);
  const guest = useGuest();
  const input = useRef<HTMLInputElement>(null);
  const digits = phone.replace(/\D/g, "");
  const valid = digits.length === 10;

  useEffect(() => {
    input.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!valid || state === "calling") return;
    setState("calling");
    setMessage("");
    // so the team can find this guest's cart while they talk
    const r = await placeCall({ phone: digits, guest: (await ensureGuest())?.id });
    setCallId(r.call ?? null);
    // a call that couldn't be placed is still logged (it has an id): the team has the number
    setState(r.ok || r.call ? "done" : "error");
    setMessage(r.message ?? (r.ok ? "" : "The call couldn’t be placed. Try again shortly."));
  };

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
          {state === "done" ? TITLE[now?.status ?? "calling"] : "Speak to someone"}
        </h2>

        {state === "done" ? (
          <>
            <p className="mt-2 text-[14px] text-[var(--color-muted)]" role="status" data-call-status={now?.status ?? "calling"}>
              {now?.message ?? message}
            </p>
            <p className="tnum mt-2 text-[13px] text-[var(--color-faint)]">{formatPhone(digits)}</p>
            {guest && <CartCode code={guest.code} />}
            <button type="button" onClick={onClose} className="btn btn-primary mt-6 w-full">Back to the shop</button>
            {now?.done && now.status !== "connected" && (
              <button type="button" onClick={() => { setCallId(null); setState("idle"); }} className="btn btn-outline mt-3 w-full">
                Try the call again
              </button>
            )}
          </>
        ) : (
          <>
            <p className="mt-2 text-[14px] text-[var(--color-muted)]">We’ll call you, then ring someone from the team. How should we reach you?</p>

            <Link href={`/signin?next=${encodeURIComponent(path)}`} onClick={onClose} className="btn btn-primary mt-6 h-auto min-h-[46px] w-full px-4 py-3 text-center leading-snug whitespace-normal" data-call-signin>
              Sign in and we’ll call your number on file
            </Link>

            <div className="my-5 flex items-center gap-3 text-[12px] text-[var(--color-faint)]">
              <span className="h-px flex-1 bg-[var(--color-hairline)]" /> or <span className="h-px flex-1 bg-[var(--color-hairline)]" />
            </div>

            <form onSubmit={submit}>
              <label htmlFor="call-phone" className="text-[13px] text-[var(--color-muted)]">Your phone number</label>
              <div className="mt-2 flex gap-2">
                <input
                  ref={input}
                  id="call-phone"
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel-national"
                  placeholder="(602) 555-0123"
                  value={phone}
                  onChange={(e) => setPhone(formatPhone(e.target.value))}
                  className="field h-[46px] min-w-0 flex-1 text-[15px]"
                />
                <button type="submit" className="btn btn-outline h-[46px] shrink-0 px-5" disabled={!valid || state === "calling"}>
                  {state === "calling" ? "Calling…" : "Call me"}
                </button>
              </div>
              <p className={`mt-2 text-[12px] ${state === "error" ? "text-[var(--color-clay)]" : "text-[var(--color-faint)]"}`} role="status">
                {state === "error" ? message : "US numbers only. We use it to reach you about this, nothing else."}
              </p>
            </form>
            {guest && <CartCode code={guest.code} />}
          </>
        )}
      </div>
    </div>
  );
}

/** What a guest reads out so the team can open their cart. */
function CartCode({ code }: { code: string }) {
  return (
    <p className="mt-5 flex items-center justify-between gap-4 border border-[var(--color-hairline-strong)] px-4 py-3 text-[13px] text-[var(--color-muted)]" data-cart-code={code}>
      <span>Your cart code. Read it out and we can add things while you talk.</span>
      <span className="num text-[24px] leading-none tracking-[0.12em] text-[var(--color-ivory)]" aria-label={code.split("").join(" ")}>{code}</span>
    </p>
  );
}

/**
 * "Speak to someone": a copper button that sits beside Ask Val at the bottom right. A signed-in
 * member's phone is rung right away; a guest is asked to sign in or give a number to be called on.
 * Either way the button (or dialog) then says how the call is really going. On phones it's a
 * half-width bar like Val's.
 */
export function CallRepButton({ hidden = false }: { hidden?: boolean }) {
  const [state, setState] = useState<CallState>("idle");
  const [asking, setAsking] = useState(false);
  const [callId, setCallId] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const now = useCall(callId);
  const { signedIn, memberId } = useSession();
  const bridged = signedIn && !!memberId;

  const call = async () => {
    if (!bridged) return setAsking(true);
    if (state === "calling" || (state === "done" && now && !now.done)) return;
    setState("calling");
    const r = await placeCall({ member_id: memberId });
    setMessage(r.message ?? "Tap to try again");
    setCallId(r.call ?? null);
    setState(r.ok || r.call ? "done" : "error");
  };
  // how it ended stays up for a moment, then the button is ready again
  useEffect(() => {
    if (state !== "error" && !(state === "done" && now?.done)) return;
    const t = window.setTimeout(() => {
      setState("idle");
      setCallId(null);
    }, 12_000);
    return () => window.clearTimeout(t);
  }, [state, now?.done]);

  const [title, note] =
    state === "calling"
      ? ["Calling…", "Ringing your phone"]
      : state === "done"
        ? [TITLE[now?.status ?? "calling"], now?.message ?? message]
        : state === "error"
          ? ["Couldn’t call", message]
          : ["Speak to someone", bridged ? "We’ll call your phone" : "We’ll call you"];

  // phones show one short line in the bottom bar; the title and note show from sm up
  const short = state === "calling" ? "Calling…" : state === "done" ? TITLE[now?.status ?? "calling"] : state === "error" ? "Try again" : "Speak to someone";

  return (
    <>
      <button
        type="button"
        onClick={call}
        disabled={state === "calling"}
        aria-hidden={hidden}
        tabIndex={hidden ? -1 : 0}
        aria-label={`${title}. ${note}`}
        aria-haspopup={bridged ? undefined : "dialog"}
        aria-live="polite"
        data-call-rep
        className={`call-ring relative flex h-[52px] flex-1 origin-bottom-right items-center justify-center gap-2.5 bg-[var(--color-copper)] px-3 text-white shadow-[var(--shadow-float)] transition-[transform,opacity,background-color] ease-[var(--ease-out)] hover:-translate-y-0.5 hover:bg-[var(--color-copper-deep)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-copper)] active:scale-95 disabled:cursor-progress sm:h-auto sm:flex-none sm:justify-start sm:gap-3.5 sm:rounded-none sm:py-2 sm:pr-6 sm:pl-2 ${
          hidden ? "pointer-events-none scale-50 opacity-0 duration-200" : "scale-100 opacity-100 delay-100 duration-500"
        }`}
      >
        <span className="grid size-8 shrink-0 place-items-center rounded-full bg-white/15 ring-1 ring-white/30 sm:size-11">
          <Phone size={17} strokeWidth={1.6} aria-hidden className={state === "calling" ? "animate-pulse" : ""} />
        </span>
        <span className="text-[14px] font-medium whitespace-nowrap sm:hidden">{short}</span>
        <span className="hidden text-left sm:block">
          <span className="display block text-[19px] leading-none">{title}</span>
          <span className="mt-1 block max-w-[34ch] text-[12px] text-white/80">{note}</span>
        </span>
      </button>
      {/* on the body, so the dock's own layer can't trap it */}
      {asking && createPortal(<GuestCallDialog onClose={() => setAsking(false)} />, document.body)}
    </>
  );
}
