"use client";

import { useCallback, useEffect, useState } from "react";
import { useAdmin, usPhone } from "./data";
import { Panel, Pill } from "./ui";

type Person = { phone: string; name: string; since: number | null; calls_only: boolean };
type Shift = { me: string; team: Person[]; usual: string | null };
const POLL_MS = 5000;

/** Who support calls ring, in order. Anyone on the team can put people on or off, or in another's place. Owners can add numbers that only take calls. */
export function OnSupport() {
  const { data } = useAdmin();
  const [shift, setShift] = useState<Shift | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const mayChange = !!data?.me.actions.includes("calls.handle");
  const mayAdd = !!data?.me.actions.includes("admins.manage");

  const load = useCallback(async () => {
    const r = await fetch("/api/admin/shift", { cache: "no-store" }).catch(() => null);
    if (r?.ok) setShift(await r.json());
  }, []);
  useEffect(() => {
    load();
    const t = window.setInterval(() => document.visibilityState === "visible" && load(), POLL_MS);
    return () => window.clearInterval(t);
  }, [load]);

  const send = async (path: string, method: string, body?: unknown) => {
    setBusy(true);
    const r = await fetch(`/api/admin/shift${path}`, { method, headers: { "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }).catch(() => null);
    const d = await r?.json().catch(() => null);
    setBusy(false);
    setError(r?.ok ? "" : (d?.message ?? "That didn’t save. Try again."));
    if (r?.ok) setShift(d);
    return !!r?.ok;
  };
  const change = (body: { on?: string; off?: string }) => send("", "POST", body);

  if (!shift) return null;
  const on = shift.team.filter((p) => p.since);
  const usual = shift.team.find((p) => p.phone === shift.usual); // rings because nobody is on
  const rest = shift.team.filter((p) => !p.since);
  const waiting = rest.filter((p) => p !== usual);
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
      {on.length === 0 && !usual && (
        <p className="py-5 text-[14px] text-[var(--color-muted)]">Nobody is on. Callers are told we’ll call them back.</p>
      )}
      {usual && (
        <div data-usual className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-[var(--color-hairline)] py-3.5">
          <div className="min-w-0 flex-1 basis-[calc(100%-120px)] sm:basis-0">
            <p className="text-[15px] font-medium">{label(usual)}</p>
            <p className="tnum text-[13px] text-[var(--color-muted)]">{usPhone(usual.phone)} · rings when nobody is on</p>
          </div>
          <Pill tone="good">Rings first</Pill>
          {mayChange && <button className="btn-text text-[13px]" disabled={busy} onClick={() => change({ off: usual.phone })}>Take off</button>}
        </div>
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
      {waiting.length > 0 && (
        <>
          <p className="mt-6 text-[13px] font-medium text-[var(--color-muted)]">Not taking calls</p>
          <ul>
            {waiting.map((p) => (
              <li key={p.phone} data-off-support={p.phone} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-[var(--color-hairline)] py-3">
                <div className="min-w-0 flex-1">
                  <p className="text-[15px]">{label(p)}</p>
                  <p className="tnum text-[13px] text-[var(--color-muted)]">{usPhone(p.phone)}{p.calls_only && " · calls only"}</p>
                </div>
                {removing === p.phone ? (
                  <div className="flex items-center gap-4">
                    <button className="btn btn-sm btn-primary h-9 px-4" disabled={busy} onClick={async () => { await send(`/people/${p.phone}`, "DELETE"); setRemoving(null); }}>Remove {p.name}</button>
                    <button className="btn-text text-[13px]" onClick={() => setRemoving(null)}>Keep</button>
                  </div>
                ) : (
                  <div className="flex items-center gap-4">
                    {mayAdd && p.calls_only && <button className="btn-text text-[13px]" aria-label={`Remove ${p.name}`} onClick={() => setRemoving(p.phone)}>Remove</button>}
                    {mayChange && <button className="btn btn-sm btn-outline h-9 px-4" aria-label={`Put ${p.name} on`} disabled={busy} onClick={() => change({ on: p.phone })}>Put on</button>}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {mayAdd && (
        <form
          className="mt-6 flex flex-wrap items-end gap-3"
          onSubmit={async (e) => {
            e.preventDefault();
            const form = e.currentTarget;
            const f = new FormData(form);
            if (await send("/people", "POST", { name: f.get("name"), phone: f.get("phone") })) form.reset();
          }}
        >
          <div className="min-w-[140px] flex-1">
            <label htmlFor="ct-name" className="field-label">Name</label>
            <input id="ct-name" name="name" className="field" maxLength={60} autoComplete="off" required />
          </div>
          <div className="min-w-[140px] flex-1">
            <label htmlFor="ct-phone" className="field-label">Phone number</label>
            <input id="ct-phone" name="phone" type="tel" className="field" autoComplete="off" required />
          </div>
          <button className="btn btn-outline" disabled={busy}>Add number</button>
          <p className="field-help w-full">For someone who only takes calls. They can’t sign in here. Put them on when they should ring.</p>
        </form>
      )}
      {error && <p role="alert" className="mt-3 text-[13px] text-[var(--color-clay)]">{error}</p>}
      <p className="mt-3 text-[13px] text-[var(--color-muted)]">Or text Val “admin”, then “I’m working”, “off”, or “hand off to” and a name.</p>
    </Panel>
  );
}
