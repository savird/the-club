"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { formatPhone } from "@/lib/account";
import { PageHeader, Panel } from "./ui";

type Settings = {
  on: boolean;
  numbers: string[];
  max_members: number;
  one_order: boolean;
  hold: boolean;
  free_membership: boolean;
  closed_message: string;
  pickup: { name: string; address: string };
  license: { name: string; number: string };
  agents: Record<string, string>;
};
type Reply = { settings: Settings; joined: number; drivers: { id: string; name: string }[] };
/** As it's typed: the list is one number per line, and a count can be emptied. */
type Form = Omit<Settings, "numbers" | "max_members"> & { numbers: string; max_members: string };

const toForm = ({ on, numbers, max_members, one_order, hold, free_membership, closed_message, pickup, license, agents }: Settings): Form => ({
  on, one_order, hold, free_membership, closed_message, license, agents,
  pickup: { name: pickup.name, address: pickup.address }, // the server works out where it is
  numbers: numbers.map(formatPhone).join("\n"),
  max_members: String(max_members),
});
const lines = (text: string) => text.split(/[\n,;]+/).map((n) => n.trim()).filter(Boolean);

const Switch = ({ label, help, on, onChange }: { label: string; help: ReactNode; on: boolean; onChange: (on: boolean) => void }) => (
  <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2">
    <input type="checkbox" className="mt-0.5 size-5 shrink-0 accent-[var(--color-ink)]" checked={on} onChange={(e) => onChange(e.target.checked)} />
    <span>
      <span className="block text-[15px] font-medium">{label}</span>
      <span className="mt-0.5 block text-[13px] text-[var(--color-muted)]">{help}</span>
    </span>
  </label>
);

const Text = ({ id, label, value, onChange, help, ...more }: { id: string; label: string; value: string; onChange: (v: string) => void; help?: ReactNode; required?: boolean; maxLength?: number; placeholder?: string }) => (
  <div>
    <label htmlFor={id} className="field-label">{label}</label>
    <input id={id} className="field" autoComplete="off" value={value} onChange={(e) => onChange(e.target.value)} {...more} />
    {help && <p className="field-help">{help}</p>}
  </div>
);

/** Who may join and order during the pilot, and what drivers and trip reports need (owners only). Only what was changed is sent. */
export function Pilot() {
  const [was, setWas] = useState<Form | null>(null);
  const [f, setF] = useState<Form | null>(null);
  const [info, setInfo] = useState<Reply | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  const call = async (init?: RequestInit) => {
    const r = await fetch("/api/admin/pilot/rules", { cache: "no-store", ...init }).catch(() => null);
    const d = (await r?.json().catch(() => null)) as (Reply & { message?: string }) | null;
    if (!r?.ok || !d?.settings) {
      setError(typeof d?.message === "string" ? d.message : "Couldn’t reach the pilot settings. Try again.");
      return false;
    }
    setWas(toForm(d.settings));
    setF(toForm(d.settings));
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
  const save = async () => {
    if (!f || !was) return;
    const changed = Object.fromEntries(Object.entries(f).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(was[k as keyof Form]))) as Partial<Form>;
    const body = {
      ...changed,
      ...(changed.numbers !== undefined && { numbers: lines(changed.numbers) }),
      ...(changed.max_members !== undefined && { max_members: +changed.max_members }),
    };
    setBusy(true);
    setSaved(await call({ method: "PUT", body: JSON.stringify(body) }));
    setBusy(false);
  };
  const count = f ? lines(f.numbers).length : 0;
  const changed = !!f && JSON.stringify(f) !== JSON.stringify(was);

  return (
    <>
      <PageHeader title="Pilot" sub="Who can join and order during the pilot, and what drivers and trip reports need." />
      {error && !f && <p role="alert" className="text-[14px] text-[var(--color-clay)]">{error}</p>}
      {f && info && (
        <form className="max-w-[560px] space-y-12" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <div>
            <Switch label="Pilot on" help="Only the numbers below can join or order. Off: anyone can, and the two order rules below don’t apply." on={f.on} onChange={(on) => edit({ on })} />
            {f.on && !count && <p className="mt-2 text-[14px] text-[var(--color-clay)]">With no numbers on the list, nobody can join or order.</p>}
          </div>

          <Panel title="Members">
            <div className="space-y-6 pt-5">
              <div>
                <label htmlFor="p-numbers" className="field-label">Allowed numbers</label>
                <textarea id="p-numbers" rows={8} className="field tnum h-auto resize-y py-3 leading-relaxed" autoComplete="off" spellCheck={false} placeholder="(602) 555-0100" value={f.numbers} onChange={(e) => edit({ numbers: e.target.value })} />
                <p className="field-help">One mobile number per line. {count} on the list. Members who joined before need to be on it to order.</p>
              </div>
              <div>
                <label htmlFor="p-max" className="field-label">Most new members</label>
                <input id="p-max" type="number" inputMode="numeric" required min={1} max={500} step={1} className="field tnum" value={f.max_members} onChange={(e) => edit({ max_members: e.target.value })} />
                <p className="field-help" data-joined>{info.joined} of {was?.max_members} joined. Accounts from before the pilot don’t count.</p>
              </div>
              <Switch label="Free membership" help="Both plans show $0, whether the pilot is on or off." on={f.free_membership} onChange={(free_membership) => edit({ free_membership })} />
              <Text id="p-closed" label="Message for everyone else" maxLength={200} value={f.closed_message} onChange={(closed_message) => edit({ closed_message })} help="Shown when a number isn’t on the list or the places are taken. Leave it empty for the usual message." />
            </div>
          </Panel>

          <Panel title="Orders">
            <div className="space-y-3 pt-4">
              <Switch label="One order each a day" help="Canceled orders don’t count." on={f.one_order} onChange={(one_order) => edit({ one_order })} />
              <Switch label="Hold orders for routes" help="Drivers aren’t offered orders. They wait until the team sends the routes." on={f.hold} onChange={(hold) => edit({ hold })} />
              <p className="text-[14px] text-[var(--color-muted)]">When Val takes orders, and the most in a day, are in <Link href="/admin/hours" className="btn-text">Order hours</Link>.</p>
            </div>
          </Panel>

          <Panel title="Pickup">
            <div className="space-y-6 pt-5">
              <Text id="p-place" label="Name" required maxLength={80} value={f.pickup.name} onChange={(name) => edit({ pickup: { ...f.pickup, name } })} />
              <Text id="p-address" label="Address" required maxLength={160} value={f.pickup.address} onChange={(address) => edit({ pickup: { ...f.pickup, address } })} help="Where drivers collect the bags. Include the city and ZIP code: it’s found on the map when you save." />
            </div>
          </Panel>

          <Panel title="Licenses">
            <div className="space-y-6 pt-5">
              <p className="text-[14px] text-[var(--color-muted)]">Printed on trip reports filed from now on. The dispensary appears once both its name and number are entered.</p>
              <Text id="p-legal" label="Dispensary legal name" maxLength={120} placeholder="Not entered yet" value={f.license.name} onChange={(name) => edit({ license: { ...f.license, name } })} />
              <Text id="p-license" label="Dispensary license number" maxLength={60} placeholder="Not entered yet" value={f.license.number} onChange={(number) => edit({ license: { ...f.license, number } })} />
              {info.drivers.map((d) => (
                <Text key={d.id} id={`p-agent-${d.id}`} label={`${d.name}, facility agent license number`} maxLength={60} placeholder="Not entered yet" value={f.agents[d.id] ?? ""} onChange={(n) => edit({ agents: { ...f.agents, [d.id]: n } })} />
              ))}
              {!info.drivers.length && <p className="text-[14px]">No drivers yet. <Link href="/admin/drivers" className="btn-text">Add a driver</Link> to enter their license number.</p>}
            </div>
          </Panel>

          <div>
            <button className="btn btn-lg btn-primary" disabled={busy || !changed}>{busy ? "Saving…" : "Save"}</button>
            {error && <p role="alert" className="mt-4 text-[14px] text-[var(--color-clay)]">{error}</p>}
            <p role="status" className="mt-4 text-[14px] text-[var(--color-muted)]">{saved ? "Saved." : changed && !busy ? "You have changes that aren’t saved." : ""}</p>
          </div>
        </form>
      )}
    </>
  );
}
