"use client";

import { useCallback, useEffect, useState } from "react";
import { useAdmin, usPhone } from "./data";
import { Panel, Pill } from "./ui";

type Person = { phone: string; name: string; since: number | null };
type Shift = { me: string; team: Person[]; usual: boolean };
const POLL_MS = 5000;

/** Who support calls ring, in order. Anyone on the team can go on or off, or put someone in another's place. */
export function OnSupport() {
  const { data } = useAdmin();
  const [shift, setShift] = useState<Shift | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const mayChange = !!data?.me.actions.includes("calls.handle");

  const load = useCallback(async () => {
    const r = await fetch("/api/admin/shift", { cache: "no-store" }).catch(() => null);
    if (r?.ok) setShift(await r.json());
  }, []);
  useEffect(() => {
    load();
    const t = window.setInterval(() => document.visibilityState === "visible" && load(), POLL_MS);
    return () => window.clearInterval(t);
  }, [load]);

  const change = async (body: { on?: string; off?: string }) => {
    setBusy(true);
    const r = await fetch("/api/admin/shift", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
    const d = await r?.json().catch(() => null);
    setBusy(false);
    setError(r?.ok ? "" : (d?.message ?? "That didn’t save. Try again."));
    if (r?.ok) setShift(d);
  };

  if (!shift) return null;
  const on = shift.team.filter((p) => p.since);
  const rest = shift.team.filter((p) => !p.since);
  const mine = on.some((p) => p.phone === shift.me);
  const label = (p: Person) => (p.phone === shift.me ? `${p.name} (you)` : p.name);

  return (
    <Panel
      title="On support"
      className="mb-12"
      action={
        mayChange && (
          <button className={`btn btn-sm h-9 px-4 ${mine ? "btn-outline" : "btn-primary"}`} disabled={busy} onClick={() => change(mine ? { off: shift.me } : { on: shift.me })}>
            {mine ? "Stop my calls" : "Take calls"}
          </button>
        )
      }
    >
      {on.length === 0 && (
        <p className="py-5 text-[14px] text-[var(--color-muted)]">
          {shift.usual ? "Nobody is on, so calls ring the usual support number." : "Nobody is on. Callers are told we’ll call them back."}
        </p>
      )}
      <ul>
        {on.map((p, i) => (
          <li key={p.phone} data-on-support={p.phone} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-[var(--color-hairline)] py-3.5">
            <div className="min-w-0 flex-1 basis-[calc(100%-120px)] sm:basis-0">
              <p className="text-[15px] font-medium">{label(p)}</p>
              <p className="tnum text-[13px] text-[var(--color-muted)]">
                {usPhone(p.phone)} · since {new Date(p.since! * 1000).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}
              </p>
            </div>
            <Pill tone={i ? "quiet" : "good"}>{i ? `Rings ${i + 1}${["nd", "rd"][i - 1] ?? "th"}` : "Rings first"}</Pill>
            {mayChange && (
              <div className="flex items-center gap-4">
                {rest.length > 0 && (
                  <select
                    aria-label={`Who takes over from ${p.name}`}
                    className="field h-9 w-auto py-0 text-[13px]"
                    value=""
                    disabled={busy}
                    onChange={(e) => change({ on: e.target.value, off: p.phone })}
                  >
                    <option value="" disabled>Hand off to…</option>
                    {rest.map((r) => <option key={r.phone} value={r.phone}>{label(r)}</option>)}
                  </select>
                )}
                {p.phone !== shift.me && (
                  <button className="btn-text text-[13px]" disabled={busy} onClick={() => change({ off: p.phone })}>Take off</button>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
      {error && <p role="alert" className="mt-3 text-[13px] text-[var(--color-clay)]">{error}</p>}
      <p className="mt-3 text-[13px] text-[var(--color-muted)]">Or text Val “admin”, then “I’m working”, “off”, or “hand off to” and a name.</p>
    </Panel>
  );
}
