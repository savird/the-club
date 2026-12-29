"use client";

import { useCallback, useEffect, useState } from "react";
import { Field, PASSWORD_HELP, PasswordField } from "@/components/PasswordField";
import { useAdmin, usPhone } from "./data";
import { Empty, PageHeader, Panel, Pill } from "./ui";

type Driver = { id: string; name: string; username: string; phone: string; vehicle: string; plate: string; onfleet: string; active: boolean };
type Reply = { message?: string; field?: string; driver?: { released?: string[]; still_out?: string[] } } | null;
type Failed = { message: string; field: string };
type What = "edit" | "password" | "delete";

/** The drivers' accounts for the Val Driver app. Staff set passwords here but nobody can see one. */
export function Drivers() {
  const { data, reload } = useAdmin();
  const manage = !!data?.me.actions.includes("drivers.manage");
  const [drivers, setDrivers] = useState<Driver[] | null>(null);
  const [workers, setWorkers] = useState<{ id: string; name: string }[] | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<{ id: string; what: What } | null>(null);
  const [added, setAdded] = useState(0); // empties the form after each one

  const load = useCallback(async () => {
    const r = await fetch("/api/admin/drivers", { cache: "no-store" }).catch(() => null);
    const d = await r?.json().catch(() => null);
    if (!r?.ok || !d?.drivers) return setError(d?.message ?? "Couldn’t load the drivers. Try again.");
    setDrivers(d.drivers);
    setWorkers(d.onfleet);
  }, []);
  useEffect(() => void load(), [load]);

  /** Makes one change. Gives back what went wrong, or null. */
  const change = async (path: string, method: string, body: unknown, done: (r: Reply) => string): Promise<Failed | null> => {
    setBusy(true);
    setError("");
    setNote("");
    const r = await fetch(`/api/admin/drivers${path}`, { method, headers: { "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }).catch(() => null);
    const d = (await r?.json().catch(() => null)) as Reply;
    if (r?.ok) {
      setOpen(null);
      setNote(done(d));
      await Promise.all([load(), reload()]);
    }
    setBusy(false);
    return r?.ok ? null : { message: typeof d?.message === "string" ? d.message : "That didn’t go through. Try again.", field: d?.field ?? "" };
  };
  const orders = (r: Reply) => {
    const { released = [], still_out = [] } = r?.driver ?? {};
    return (released.length ? ` To assign again: ${released.join(", ")}.` : "") + (still_out.length ? ` Still out with them: ${still_out.join(", ")}. Give it to someone else under Deliveries.` : "");
  };
  const say = (f: Failed | null) => f && setError(f.message);

  return (
    <>
      <PageHeader title="Drivers" sub="Who can sign in to the Val Driver app and be given deliveries." />
      {error && <p role="alert" className="mb-6 text-[14px] text-[var(--color-clay)]">{error}</p>}
      <p role="status" className={note ? "mb-6 text-[14px]" : "sr-only"}>{note}</p>
      <div className={`grid gap-12 ${manage ? "xl:grid-cols-[1.4fr_1fr]" : ""}`}>
        <Panel title="Accounts">
          {drivers && !drivers.length && <Empty>No drivers yet. Add the first one to start assigning deliveries.</Empty>}
          <ul>
            {drivers?.map((d) => {
              const on = (what: What) => open?.id === d.id && open.what === what;
              const toggle = (what: What) => { setError(""); setNote(""); setOpen(on(what) ? null : { id: d.id, what }); };
              return (
                <li key={d.id} data-driver={d.username} className="border-b border-[var(--color-hairline)] py-5">
                  <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
                    <div className="min-w-[200px] flex-1">
                      <p className="flex flex-wrap items-center gap-2 text-[15px] font-medium">{d.name} <Pill tone={d.active ? "good" : "quiet"}>{d.active ? "Active" : "Disabled"}</Pill></p>
                      <p className="mt-1 text-[13px] break-words text-[var(--color-muted)]">{[d.username, d.phone && usPhone(d.phone)].filter(Boolean).join(" · ")}</p>
                      <p className="text-[13px] text-[var(--color-muted)]">{[d.vehicle || "Vehicle not set", d.plate].filter(Boolean).join(" · ")}</p>
                    </div>
                    {manage && (
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                        <button className="btn-text text-[13px]" aria-expanded={on("edit")} aria-label={`Edit ${d.name}`} onClick={() => toggle("edit")}>Edit</button>
                        <button className="btn-text text-[13px]" aria-expanded={on("password")} aria-label={`Set password for ${d.name}`} onClick={() => toggle("password")}>Set password</button>
                        <button
                          className="btn-text text-[13px]"
                          disabled={busy}
                          aria-label={`${d.active ? "Disable" : "Enable"} ${d.name}`}
                          onClick={async () => say(await change(`/${d.id}/active`, "POST", { active: !d.active }, (r) => (d.active ? `${d.name} is disabled and signed out.${orders(r)}` : `${d.name} can sign in again.`)))}
                        >
                          {d.active ? "Disable" : "Enable"}
                        </button>
                        <button className="btn-text text-[13px] text-[var(--color-clay)]" aria-expanded={on("delete")} aria-label={`Delete ${d.name}`} onClick={() => toggle("delete")}>Delete</button>
                      </div>
                    )}
                  </div>
                  {on("edit") && <Details driver={d} workers={workers} busy={busy} onCancel={() => setOpen(null)} onSave={(v) => change(`/${d.id}`, "PATCH", v, () => `${v.name} is saved.`)} />}
                  {on("password") && (
                    <NewPassword name={d.name} busy={busy} onCancel={() => setOpen(null)} onSave={(password) => change(`/${d.id}/password`, "POST", { password }, () => `${d.name} has a new password and was signed out. Give it to them yourself: it can’t be shown again.`)} />
                  )}
                  {on("delete") && (
                    <div className="mt-4 flex flex-wrap items-center gap-3">
                      <p className="text-[14px]">Delete {d.name}? Past deliveries keep their name.</p>
                      <button className="btn btn-sm btn-primary" disabled={busy} onClick={async () => say(await change(`/${d.id}`, "DELETE", null, (r) => `${d.name} is deleted.${orders(r)}`))}>Delete driver</button>
                      <button className="btn-text text-[13px]" onClick={() => setOpen(null)}>Keep</button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </Panel>
        {manage && (
          <Panel title="Add a driver">
            <Details
              key={added}
              workers={workers}
              busy={busy}
              onSave={(v) => change("", "POST", v, () => {
                setAdded((n) => n + 1); // with the message, not after the list reloads: they may be typing the next one
                return `${v.name} can sign in to Val Driver now, as ${v.username}.`;
              })}
            />
          </Panel>
        )}
      </div>
    </>
  );
}

function Details({ driver: d, workers, busy, onSave, onCancel }: {
  driver?: Driver;
  workers: { id: string; name: string }[] | null;
  busy: boolean;
  onSave: (v: Record<string, string>) => Promise<Failed | null>;
  onCancel?: () => void;
}) {
  const [failed, setFailed] = useState<Failed | null>(null);
  const id = (k: string) => `d-${d?.id ?? "new"}-${k}`;
  const error = (k: string) => (failed?.field === k ? failed.message : "");
  return (
    <form
      className="mt-5 max-w-[480px] space-y-5"
      autoComplete="off"
      onSubmit={async (e) => {
        e.preventDefault();
        setFailed(await onSave(Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>));
      }}
      onChange={() => setFailed(null)}
    >
      <Field id={id("name")} name="name" label="Name" help="Members see this name when their order is on its way." maxLength={60} defaultValue={d?.name} required error={error("name")} />
      <Field id={id("username")} name="username" label="Username" autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="off" maxLength={30} defaultValue={d?.username} required error={error("username")} />
      {!d && <PasswordField id={id("password")} name="password" label="Password" autoComplete="new-password" required help={`${PASSWORD_HELP} Give it to them yourself: it can’t be shown again.`} error={error("password")} />}
      <Field id={id("phone")} name="phone" label="Mobile number (optional)" type="tel" autoComplete="off" defaultValue={d?.phone && usPhone(d.phone)} error={error("phone")} />
      <div className="grid gap-5 sm:grid-cols-2">
        <Field id={id("vehicle")} name="vehicle" label="Vehicle" help="Color and model." maxLength={60} defaultValue={d?.vehicle} />
        <Field id={id("plate")} name="plate" label="Plate" maxLength={20} defaultValue={d?.plate} />
      </div>
      {workers && (
        <div>
          <label htmlFor={id("onfleet")} className="field-label">Onfleet driver</label>
          <select id={id("onfleet")} name="onfleet_id" className="field" defaultValue={d?.onfleet ?? ""}>
            <option value="">Not linked</option>
            {workers.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
          {error("onfleet") ? <p role="alert" className="mt-2 text-[13px] text-[var(--color-clay)]">{error("onfleet")}</p> : <p className="field-help">Linked, their deliveries show under them in Onfleet too.</p>}
        </div>
      )}
      {failed && !failed.field && <p role="alert" className="text-[13px] text-[var(--color-clay)]">{failed.message}</p>}
      <div className="flex items-center gap-4">
        <button className={`btn btn-primary ${d ? "" : "w-full"}`} disabled={busy}>{d ? "Save" : "Add driver"}</button>
        {onCancel && <button type="button" className="btn-text text-[13px]" onClick={onCancel}>Cancel</button>}
      </div>
    </form>
  );
}

function NewPassword({ name, busy, onSave, onCancel }: { name: string; busy: boolean; onSave: (password: string) => Promise<Failed | null>; onCancel: () => void }) {
  const [error, setError] = useState("");
  return (
    <form
      className="mt-4 max-w-[480px] space-y-4"
      autoComplete="off"
      onSubmit={async (e) => {
        e.preventDefault();
        setError((await onSave(String(new FormData(e.currentTarget).get("password") ?? "")))?.message ?? "");
      }}
    >
      <PasswordField id="d-password" name="password" label="New password" autoComplete="new-password" required autoFocus help={`${PASSWORD_HELP} ${name} is signed out when you save.`} error={error} onChange={() => setError("")} />
      <div className="flex items-center gap-4">
        <button className="btn btn-primary" disabled={busy}>Save password</button>
        <button type="button" className="btn-text text-[13px]" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
