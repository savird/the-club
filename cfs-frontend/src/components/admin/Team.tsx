"use client";

import { useCallback, useEffect, useState } from "react";
import { useAdmin, usPhone } from "./data";
import { PageHeader, Panel } from "./ui";

type Admin = { phone: string; name: string; role: "owner" | "staff"; fixed?: boolean };
const ROLE = { owner: "Owner", staff: "Staff" } as const;

/** The approved admin numbers (owners only). Removing one ends its texts and its dashboard sign-in. */
export function Team() {
  const { data } = useAdmin();
  const [list, setList] = useState<Admin[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);

  const call = useCallback(async (path = "", method = "GET", body?: unknown) => {
    setBusy(true);
    setError("");
    const r = await fetch(`/api/admin/team${path}`, { method, cache: "no-store", ...(body ? { body: JSON.stringify(body) } : {}) }).catch(() => null);
    const d = await r?.json().catch(() => null);
    setBusy(false);
    if (r?.ok && d?.admins) {
      setList(d.admins);
      return true;
    }
    setError(d?.message ?? "Couldn’t reach the team list. Try again.");
    return false;
  }, []);
  useEffect(() => void call(), [call]);

  return (
    <>
      <PageHeader title="Team" sub="Only these numbers can sign in here or text Val “admin”. Everyone else is a customer." />
      {error && <p role="alert" className="mb-6 text-[14px] text-[var(--color-clay)]">{error}</p>}
      <div className="grid gap-12 xl:grid-cols-[1.4fr_1fr]">
        <Panel title="Approved numbers">
          <ul>
            {list?.map((a) => (
              <li key={a.phone} className="flex flex-wrap items-center gap-x-4 gap-y-3 border-b border-[var(--color-hairline)] py-4">
                <div className="min-w-[180px] flex-1">
                  <p className="text-[15px] font-medium">
                    {a.name}
                    {a.phone === data?.me.phone && <span className="ml-2 text-[13px] font-normal text-[var(--color-muted)]">You</span>}
                  </p>
                  <p className="tnum text-[13px] text-[var(--color-muted)]">{usPhone(a.phone)}</p>
                </div>
                {a.fixed ? (
                  <p className="text-[13px] text-[var(--color-muted)]">Owner, set by VAL_OWNER_PHONES</p>
                ) : confirming === a.phone ? (
                  <div className="flex flex-wrap items-center gap-3">
                    <p className="text-[14px]">End {a.name}’s access now?</p>
                    <button className="btn btn-sm btn-primary" disabled={busy} onClick={async () => { await call(`/${a.phone}`, "DELETE"); setConfirming(null); }}>Remove</button>
                    <button className="btn-text text-[13px]" onClick={() => setConfirming(null)}>Keep</button>
                  </div>
                ) : (
                  <div className="flex items-center gap-4">
                    <select aria-label={`${a.name}’s role`} className="field w-[120px]" value={a.role} disabled={busy} onChange={(e) => call(`/${a.phone}`, "PATCH", { role: e.target.value })}>
                      <option value="staff">Staff</option>
                      <option value="owner">Owner</option>
                    </select>
                    <button className="btn-text text-[13px]" onClick={() => setConfirming(a.phone)} aria-label={`Remove ${a.name}`}>Remove</button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </Panel>

        <Panel title="Add a number">
          <form
            className="mt-5 space-y-5"
            onSubmit={async (e) => {
              e.preventDefault();
              const form = e.currentTarget;
              const f = new FormData(form);
              if (await call("", "POST", { name: f.get("name"), phone: f.get("phone"), role: f.get("role") })) form.reset();
            }}
          >
            <div>
              <label htmlFor="t-name" className="field-label">Name</label>
              <input id="t-name" name="name" className="field" maxLength={60} autoComplete="off" required />
            </div>
            <div>
              <label htmlFor="t-phone" className="field-label">Mobile number</label>
              <input id="t-phone" name="phone" type="tel" className="field" autoComplete="off" required />
            </div>
            <div>
              <label htmlFor="t-role" className="field-label">Role</label>
              <select id="t-role" name="role" className="field" defaultValue="staff">
                {(["staff", "owner"] as const).map((r) => <option key={r} value={r}>{ROLE[r]}</option>)}
              </select>
              <p className="field-help">Staff handle orders, carts, calls, payments and deliveries. Owners can also change this list and the order hours.</p>
            </div>
            <button className="btn btn-primary w-full" disabled={busy}>Add number</button>
          </form>
        </Panel>
      </div>
    </>
  );
}
