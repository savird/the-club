"use client";

import { useEffect, useState } from "react";
import { PageHeader } from "./ui";

type Settings = { open: string | null; close: string | null; days: number[] | null; daily_cap: number | null };
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const EVERY_DAY = DAYS.map((_, i) => i);

/** The hours, days and daily cap for new orders (owners only). A field left empty sets no limit. */
export function OrderHours() {
  const [s, setS] = useState<Settings | null>(null);
  const [blocked, setBlocked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  const call = async (init?: RequestInit) => {
    const r = await fetch("/api/admin/pilot", { cache: "no-store", ...init }).catch(() => null);
    const d = await r?.json().catch(() => null);
    if (!r?.ok || !d?.settings) {
      setError(typeof d?.message === "string" ? d.message : "Couldn’t reach the order hours. Try again.");
      return false;
    }
    setS(d.settings);
    setBlocked(d.blocked);
    setError("");
    return true;
  };
  useEffect(() => void call(), []);

  const edit = (change: Partial<Settings>) => {
    setS((x) => (x ? { ...x, ...change } : x));
    setSaved(false);
    setError("");
  };
  const days = s?.days ?? EVERY_DAY;

  return (
    <>
      <PageHeader title="Order hours" sub="Limits on new orders, by website, text or the team. An empty field means no limit." />
      {error && <p role="alert" className="mb-6 text-[14px] text-[var(--color-clay)]">{error}</p>}
      {s && (
        <form
          className="max-w-[520px] space-y-8"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setSaved(await call({ method: "PUT", body: JSON.stringify({ ...s, days: days.length === 7 ? null : days }) }));
            setBusy(false);
          }}
        >
          <div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label htmlFor="h-open" className="field-label">Opens</label>
                <input id="h-open" type="time" className="field" value={s.open ?? ""} onChange={(e) => edit({ open: e.target.value || null })} />
              </div>
              <div>
                <label htmlFor="h-close" className="field-label">Closes</label>
                <input id="h-close" type="time" className="field" value={s.close ?? ""} onChange={(e) => edit({ close: e.target.value || null })} />
              </div>
            </div>
            <p className="field-help">Phoenix time.</p>
          </div>
          <fieldset>
            <legend className="field-label">Days</legend>
            <div className="flex flex-wrap gap-2">
              {DAYS.map((d, i) => {
                const on = days.includes(i);
                return (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={on}
                    onClick={() => edit({ days: on ? days.filter((x) => x !== i) : [...days, i].sort() })}
                    className={`border px-3.5 py-2 text-[14px] transition-colors ${on ? "border-[var(--color-ink)] bg-[var(--color-ink)] text-[var(--color-canvas)]" : "border-[var(--color-hairline-strong)] text-[var(--color-muted)]"}`}
                  >
                    {d}
                  </button>
                );
              })}
            </div>
          </fieldset>
          <div>
            <label htmlFor="h-cap" className="field-label">Most orders in a day</label>
            <input id="h-cap" type="number" inputMode="numeric" min={1} max={300} className="field tnum" placeholder="No limit" value={s.daily_cap ?? ""} onChange={(e) => edit({ daily_cap: e.target.value ? Number(e.target.value) : null })} />
            <p className="field-help">Resets at midnight. Canceled orders don’t count.</p>
          </div>
          <div>
            <button className="btn btn-lg btn-primary" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
            <p role="status" className="mt-4 text-[14px] text-[var(--color-muted)]">
              {saved && "Saved. "}
              {saved && (blocked ? `New orders are blocked right now. Customers see: “${blocked}”` : "New orders are open right now.")}
            </p>
          </div>
        </form>
      )}
    </>
  );
}
