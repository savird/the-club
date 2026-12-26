"use client";

import { useState } from "react";
import { Star } from "lucide-react";

export type Rating = { stars: number; comment: string };

const LABELS = ["Poor", "Fair", "Good", "Very good", "Excellent"];

/** After the delivery: rate the driver out of five, with an optional comment. One rating per order. */
export function RateDriver({ id, k, driver, saved }: { id: string; k: string; driver?: string; saved: Rating | null }) {
  const [stars, setStars] = useState(0);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState<Rating | null>(null);
  const rating = saved ?? sent;

  const send = async () => {
    setBusy(true);
    setError("");
    const r = await fetch(`/api/orders/${encodeURIComponent(id)}/rating?k=${encodeURIComponent(k)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ stars, comment }),
    }).catch(() => null);
    const d = (await r?.json().catch(() => null)) as { rating?: Rating; message?: string } | null;
    if (r?.ok && d?.rating) setSent(d.rating);
    else setError(d?.message ?? "That didn’t go through. Try again.");
    setBusy(false);
  };

  return (
    <section aria-labelledby="rate" className="mt-8 max-w-[640px] rounded-[var(--radius-panel)] border border-[var(--color-hairline)] bg-[var(--color-raised)] p-6">
      {rating ? (
        <div role="status">
          <h2 id="rate" className="display text-[26px]">Thanks for rating {driver ?? "your driver"}</h2>
          <p className="mt-2 text-[15px]">
            {rating.stars} of 5{rating.comment && <span className="text-[var(--color-muted)]"> · “{rating.comment}”</span>}
          </p>
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <h2 id="rate" className="display text-[26px]">How was {driver ? `your delivery with ${driver}` : "your delivery"}?</h2>
          <fieldset className="mt-4">
            <legend className="sr-only">Rating out of five</legend>
            <div className="flex items-center">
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
          <button className="btn btn-primary mt-4" disabled={!stars || busy}>{busy ? "Sending…" : "Send rating"}</button>
        </form>
      )}
    </section>
  );
}
