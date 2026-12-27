"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Star, X } from "lucide-react";

export type Rating = { stars: number; comment: string };

const LABELS = ["Poor", "Fair", "Good", "Very good", "Excellent"];
const closedKey = (id: string) => `val-rating-closed:${id}`;
const wasClosed = (id: string) => {
  try {
    return localStorage.getItem(closedKey(id)) === "1";
  } catch {
    return false; // storage is blocked: ask again next time
  }
};

/**
 * After the delivery: rate the driver out of five, with an optional comment. One rating per order.
 * It opens by itself over the page once the order is delivered. Closing it leaves a button here instead,
 * and it doesn't open by itself again for that order.
 */
export function RateDriver({ id, k, driver, saved }: { id: string; k: string; driver?: string; saved: Rating | null }) {
  const [sent, setSent] = useState<Rating | null>(null);
  const [open, setOpen] = useState(() => !saved && !wasClosed(id)); // only ever rendered once the order has loaded
  const opener = useRef<HTMLButtonElement>(null);
  const rating = saved ?? sent;

  const close = useCallback(() => {
    try {
      localStorage.setItem(closedKey(id), "1");
    } catch {}
    setOpen(false);
    requestAnimationFrame(() => opener.current?.focus());
  }, [id]);

  return (
    <>
      {rating && !open && (
        <section aria-labelledby="rated" className="mt-8 max-w-[640px] rounded-[var(--radius-panel)] border border-[var(--color-hairline)] bg-[var(--color-raised)] p-6">
          <h2 id="rated" className="display text-[26px]">Thanks for rating {driver ?? "your driver"}</h2>
          <Given rating={rating} />
        </section>
      )}
      {!rating && !open && (
        <button ref={opener} type="button" className="btn btn-primary mt-8" onClick={() => setOpen(true)}>
          Rate your delivery
        </button>
      )}
      {open && createPortal(<RateDialog id={id} k={k} driver={driver} rating={rating} onSent={setSent} onClose={close} />, document.body)}
    </>
  );
}

const Given = ({ rating }: { rating: Rating }) => (
  <p className="mt-2 text-[15px]">
    {rating.stars} of 5{rating.comment && <span className="text-[var(--color-muted)]"> · “{rating.comment}”</span>}
  </p>
);

function RateDialog({ id, k, driver, rating, onSent, onClose }: { id: string; k: string; driver?: string; rating: Rating | null; onSent: (r: Rating) => void; onClose: () => void }) {
  const [stars, setStars] = useState(0);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const panel = useRef<HTMLDivElement>(null);
  const done = !!rating;

  // focus starts on the panel, and moves back to it when the form is replaced by the thank-you
  useEffect(() => panel.current?.focus(), [done]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") return onClose();
      if (e.key !== "Tab" || !panel.current) return;
      // Tab stays inside while it's open
      const all = [...panel.current.querySelectorAll<HTMLElement>("button:not(:disabled), input, textarea")];
      const first = all[0], last = all[all.length - 1], at = document.activeElement;
      if (!panel.current.contains(at)) {
        e.preventDefault();
        first?.focus();
      } else if (e.shiftKey && (at === first || at === panel.current)) {
        e.preventDefault();
        last?.focus();
      } else if (!e.shiftKey && at === last) {
        e.preventDefault();
        first?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const send = async () => {
    setBusy(true);
    setError("");
    const r = await fetch(`/api/orders/${encodeURIComponent(id)}/rating?k=${encodeURIComponent(k)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ stars, comment }),
    }).catch(() => null);
    const d = (await r?.json().catch(() => null)) as { rating?: Rating; message?: string } | null;
    if (r?.ok && d?.rating) onSent(d.rating);
    else setError(d?.message ?? "That didn’t go through. Try again.");
    setBusy(false);
  };

  return (
    // the same layers and sizing as the call dialog (CallRepButton.tsx): under the age gate, never wider than a phone
    <div className="fixed inset-0 z-[90] grid grid-cols-[minmax(0,1fr)] place-items-end overflow-hidden overscroll-contain bg-black/45 backdrop-blur-[2px] sm:place-items-center" onClick={onClose}>
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby="rate"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="relative w-full min-w-0 max-h-[100dvh] overflow-y-auto border border-[var(--color-hairline-strong)] bg-[var(--color-raised)] px-6 pt-7 pb-[max(24px,env(safe-area-inset-bottom))] text-[var(--color-ivory)] shadow-[var(--shadow-float)] outline-none sm:max-w-[460px] sm:pb-7"
      >
        <button type="button" onClick={onClose} className="icon-btn absolute top-3 right-3" aria-label="Close">
          <X size={18} />
        </button>
        {rating ? (
          <div role="status">
            <h2 id="rate" className="display pr-10 text-[28px] leading-tight">Thanks for rating {driver ?? "your driver"}</h2>
            <Given rating={rating} />
            <button type="button" onClick={onClose} className="btn btn-primary mt-6 w-full">Done</button>
          </div>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <h2 id="rate" className="display pr-10 text-[28px] leading-tight">How was {driver ? `your delivery with ${driver}` : "your delivery"}?</h2>
            <fieldset className="mt-4">
              <legend className="sr-only">Rating out of five</legend>
              <div className="flex flex-wrap items-center">
                {LABELS.map((label, i) => (
                  <label key={label} className="cursor-pointer">
                    <input type="radio" name="stars" className="peer sr-only" checked={stars === i + 1} onChange={() => setStars(i + 1)} aria-label={`${i + 1} of 5, ${label}`} />
                    <span className="grid size-11 place-items-center peer-focus-visible:outline-2 peer-focus-visible:outline-[var(--color-brass)]">
                      <Star size={28} strokeWidth={1.3} className={i < stars ? "fill-[var(--color-brass)] text-[var(--color-brass)]" : "text-[var(--color-muted)]"} aria-hidden />
                    </span>
                  </label>
                ))}
                <span className="ml-3 text-[14px] text-[var(--color-muted)]" aria-hidden>{stars ? LABELS[stars - 1] : ""}</span>
              </div>
            </fieldset>
            <label htmlFor="rate-comment" className="mt-4 block text-[14px]">Comment (optional)</label>
            <textarea id="rate-comment" rows={3} maxLength={500} value={comment} onChange={(e) => setComment(e.target.value)} className="field mt-2 h-auto w-full py-3" />
            {error && <p role="alert" className="mt-3 text-[14px] text-[var(--color-clay)]">{error}</p>}
            <button className="btn btn-primary mt-5 w-full" disabled={!stars || busy}>{busy ? "Sending…" : "Send rating"}</button>
          </form>
        )}
      </div>
    </div>
  );
}
