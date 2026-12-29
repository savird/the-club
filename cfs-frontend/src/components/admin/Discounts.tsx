"use client";

import { useEffect, useState } from "react";
import { PageHeader } from "./ui";

// Numbers stay text while they're typed, so a field can be emptied.
type Code = { code: string; pct: string; active: boolean };
type Form = { member: string; box: string; subscribe: string; codes: Code[] };
type Reply = {
  discounts: { member: number; box: number; subscribe: number; codes: { code: string; pct: number; active: boolean }[] };
  box_size: number;
  bank: boolean;
  nobody_can_order: boolean;
};

const Percent = ({ id, label, value, min, max, onChange, hide = false }: { id: string; label: string; value: string; min: number; max: number; onChange: (v: string) => void; hide?: boolean }) => (
  <>
    <label htmlFor={id} className={hide ? "sr-only" : "field-label"}>{label}</label>
    <div className="relative">
      <input id={id} type="number" inputMode="numeric" required min={min} max={max} step={1} className="field tnum pr-9" value={value} onChange={(e) => onChange(e.target.value)} />
      <span className="pointer-events-none absolute top-1/2 right-4 -translate-y-1/2 text-[var(--color-muted)]" aria-hidden>%</span>
    </div>
  </>
);

/** The discount percentages and promo codes (owners only). Nothing changes until Save. */
export function Discounts() {
  const [f, setF] = useState<Form | null>(null);
  const [info, setInfo] = useState<Reply | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  const call = async (init?: RequestInit) => {
    const r = await fetch("/api/admin/discounts", { cache: "no-store", ...init }).catch(() => null);
    const d = (await r?.json().catch(() => null)) as (Reply & { message?: string }) | null;
    if (!r?.ok || !d?.discounts) {
      setError(typeof d?.message === "string" ? d.message : "Couldn’t reach the discounts. Try again.");
      return false;
    }
    const { member, box, subscribe, codes } = d.discounts;
    setF({ member: String(member), box: String(box), subscribe: String(subscribe), codes: codes.map((c) => ({ ...c, pct: String(c.pct) })) });
    setInfo(d);
    setError("");
    return true;
  };
  useEffect(() => void call(), []);

  const edit = (change: Partial<Form>) => {
    setF((x) => (x ? { ...x, ...change } : x));
    setSaved(false);
    setError("");
  };
  const editCode = (i: number, change: Partial<Code>) => f && edit({ codes: f.codes.map((c, n) => (n === i ? { ...c, ...change } : c)) });

  return (
    <>
      <PageHeader title="Discounts" sub="Used on the website, by text and when the team orders for a client. Changes start when you save." />
      {error && !f && <p role="alert" className="text-[14px] text-[var(--color-clay)]">{error}</p>}
      {f && info && (
        <form
          className="max-w-[560px] space-y-10"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            const body = { member: +f.member, box: +f.box, subscribe: +f.subscribe, codes: f.codes.map((c) => ({ ...c, pct: +c.pct })) };
            setSaved(await call({ method: "PUT", body: JSON.stringify(body) }));
            setBusy(false);
          }}
        >
          <fieldset className="grid gap-6 sm:grid-cols-3">
            <legend className="sr-only">Percentages</legend>
            <div>
              <Percent id="d-member" label="Member Discount" min={1} max={90} value={f.member} onChange={(member) => edit({ member })} />
              <p className="field-help">Off retail, on everything.</p>
            </div>
            <div>
              <Percent id="d-box" label="Box Discount" min={0} max={90} value={f.box} onChange={(box) => edit({ box })} />
              <p className="field-help">Any {info.box_size} or more items. 0 turns it off.</p>
            </div>
            <div>
              <Percent id="d-subscribe" label="Subscribe & Save" min={1} max={90} value={f.subscribe} onChange={(subscribe) => edit({ subscribe })} />
              <p className="field-help">After the other two.</p>
            </div>
          </fieldset>

          <fieldset>
            <legend className="field-label">Promo codes</legend>
            {!info.bank && <p className="mb-4 text-[14px] text-[var(--color-muted)]">Bank payment isn’t connected yet, so customers can only order with a code that takes off 100%.</p>}
            <ul className="divide-y divide-[var(--color-hairline)] border-y border-[var(--color-hairline)]">
              {f.codes.map((c, i) => (
                <li key={i} className="grid grid-cols-[minmax(0,1fr)_104px] items-center gap-3 py-4 sm:grid-cols-[minmax(0,1fr)_104px_auto_auto] sm:gap-4" data-code-row>
                  <div>
                    <label htmlFor={`c-${i}`} className="sr-only">Code</label>
                    <input id={`c-${i}`} required pattern="[A-Za-z0-9]{3,20}" title="3 to 20 letters and numbers, with no spaces" maxLength={20} autoComplete="off" spellCheck={false} placeholder="CODE" className="field uppercase" value={c.code} onChange={(e) => editCode(i, { code: e.target.value.toUpperCase() })} />
                  </div>
                  <div><Percent id={`p-${i}`} label="Percent off" hide min={1} max={100} value={c.pct} onChange={(pct) => editCode(i, { pct })} /></div>
                  <label className="flex min-h-11 cursor-pointer items-center gap-2 text-[14px]">
                    <input type="checkbox" className="size-4 accent-[var(--color-ink)]" checked={c.active} onChange={(e) => editCode(i, { active: e.target.checked })} /> On
                  </label>
                  <button type="button" className="btn-text justify-self-end text-[14px]" aria-label={`Remove ${c.code || "this code"}`} onClick={() => edit({ codes: f.codes.filter((_, n) => n !== i) })}>Remove</button>
                </li>
              ))}
              {!f.codes.length && <li className="py-4 text-[14px] text-[var(--color-muted)]">No codes.</li>}
            </ul>
            <button type="button" className="btn btn-outline mt-4" onClick={() => edit({ codes: [...f.codes, { code: "", pct: "100", active: true }] })}>Add a code</button>
          </fieldset>

          <div>
            <button className="btn btn-lg btn-primary" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
            {error && <p role="alert" className="mt-4 text-[14px] text-[var(--color-clay)]">{error}</p>}
            <p role="status" className="mt-4 text-[14px] text-[var(--color-muted)]">{saved && "Saved. The website shows it within a minute."}</p>
            {info.nobody_can_order && <p className="mt-2 text-[14px] text-[var(--color-clay)]" data-nobody>Nobody can order right now: no code that takes off 100% is on.</p>}
          </div>
        </form>
      )}
    </>
  );
}
