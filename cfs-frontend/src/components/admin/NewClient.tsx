"use client";

import { useState, type FormEvent } from "react";
import { useAdmin } from "./data";

const FIELDS = [
  { id: "first", label: "First name", max: 40 },
  { id: "last", label: "Last name", max: 40 },
  { id: "phone", label: "Mobile number", max: 30, type: "tel" },
  { id: "email", label: "Email", max: 120, type: "email" },
  { id: "username", label: "Username", max: 30 },
  { id: "password", label: "Password", max: 200 },
] as const;

/** An owner makes a member's account for them, without the ID photos or the text to Val. */
export function NewClient({ onDone, onCancel }: { onDone: (id: string) => void; onCancel: () => void }) {
  const { reload } = useAdmin();
  const [v, setV] = useState({ first: "", last: "", phone: "", email: "", username: "", password: "", address: "" });
  const [plan, setPlan] = useState("Monthly");
  const [old, setOld] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    const r = await fetch("/api/admin/clients", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...v, plan, over_21: old }) }).catch(() => null);
    const d = (await r?.json().catch(() => null)) as { id?: string; message?: string } | null;
    if (r?.ok && d?.id) {
      await reload();
      return onDone(d.id);
    }
    setBusy(false);
    setError(typeof d?.message === "string" ? d.message : r?.status === 422 ? "Check the details and try again." : "Couldn’t create the account. Try again.");
  };

  return (
    <form onSubmit={save} autoComplete="off" className="mb-10 max-w-[720px] border border-[var(--color-hairline-strong)] p-5">
      <h2 className="text-[15px] font-medium">New client</h2>
      <p className="mt-1 text-[13px] text-[var(--color-muted)]">No ID photos needed here. The driver still checks their ID at the door.</p>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        {FIELDS.map((f) => (
          <label key={f.id} className="text-[12px] text-[var(--color-muted)]">
            {f.label}
            <input
              className="field mt-1 h-10 text-[14px] text-[var(--color-ink)]" type={"type" in f ? f.type : "text"} required maxLength={f.max} autoComplete="off" autoCapitalize="off" spellCheck={false}
              value={v[f.id]} onChange={(e) => setV({ ...v, [f.id]: e.target.value })}
            />
          </label>
        ))}
        <label className="text-[12px] text-[var(--color-muted)] sm:col-span-2">
          Delivery address (optional)
          <input className="field mt-1 h-10 text-[14px] text-[var(--color-ink)]" placeholder="Street, city, state and ZIP" maxLength={200} autoComplete="off" value={v.address} onChange={(e) => setV({ ...v, address: e.target.value })} />
        </label>
        <label className="text-[12px] text-[var(--color-muted)]">
          Plan
          <select className="field mt-1 h-10 py-0 text-[14px] text-[var(--color-ink)]" value={plan} onChange={(e) => setPlan(e.target.value)}>
            <option>Monthly</option>
            <option>Yearly</option>
          </select>
        </label>
      </div>
      <label className="mt-4 flex cursor-pointer items-center gap-2 text-[14px]">
        <input type="checkbox" className="accent-[var(--color-ink)]" checked={old} onChange={(e) => setOld(e.target.checked)} />
        They are 21 or older
      </label>
      {error && <p role="alert" className="mt-3 text-[13px] text-[var(--color-clay)]">{error}</p>}
      <div className="mt-5 flex gap-3">
        <button className="btn btn-primary h-10 px-5" disabled={busy || !old}>{busy ? "Creating…" : "Create account"}</button>
        <button type="button" className="btn btn-outline h-10 px-5" disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
