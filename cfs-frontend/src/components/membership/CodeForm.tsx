"use client";

import { useState } from "react";
import type { Member } from "@/lib/data";
import { accountStep } from "@/lib/account";

/** What a right code gives: the account the number belongs to, or a ticket to join with. */
export type Confirmed = { account?: Member; ticket?: string; sample_id?: boolean };

/** Asks Val to text a code. Gives the request's id, which goes back with the code. */
export async function sendCode(phone: string): Promise<{ request?: string; message: string }> {
  const r = await accountStep<{ request: string }>("code", { phone });
  return r.ok && r.request ? { request: r.request, message: "" } : { message: r.message };
}

/** The code Val just texted to `phone`. Used to sign in and to join. */
export function CodeForm({ phone, request, onRequest, onConfirmed, onBack }: {
  phone: string;
  request: string;
  onRequest: (id: string) => void;
  onConfirmed: (c: Confirmed) => void;
  onBack: () => void;
}) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");

  return (
    <form
      className="space-y-5"
      data-code-form
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError("");
        setNote("");
        const r = await accountStep<Confirmed>("verify", { phone, request, code });
        setBusy(false);
        if (r.ok) onConfirmed(r);
        else setError(r.message);
      }}
    >
      <p className="text-[14px] text-[var(--color-muted)]" role="status">Val texted a 6-digit code to <span className="tnum text-[var(--color-ivory)]">{phone}</span>.</p>
      <div>
        <label htmlFor="code" className="field-label">Code</label>
        <input id="code" className="field tnum" inputMode="numeric" autoComplete="one-time-code" maxLength={6} required autoFocus value={code} aria-invalid={!!error} aria-describedby={error ? "code-error" : undefined} onChange={(e) => { setCode(e.target.value.replace(/\D/g, "")); setError(""); }} />
        {error && <p id="code-error" role="alert" className="mt-2 text-[13px] text-[var(--color-clay)]">{error}</p>}
        {note && <p role="status" className="mt-2 text-[13px] text-[var(--color-muted)]">{note}</p>}
      </div>
      <button className="btn btn-lg btn-primary w-full" disabled={busy || code.length < 6}>{busy ? "Checking…" : "Confirm"}</button>
      <div className="flex justify-between">
        <button type="button" className="btn-text text-[13px]" onClick={onBack}>Use another number</button>
        <button
          type="button"
          className="btn-text text-[13px]"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError("");
            const r = await sendCode(phone);
            setBusy(false);
            if (!r.request) return setError(r.message);
            onRequest(r.request);
            setCode("");
            setNote("A new code is on its way.");
          }}
        >
          Send a new code
        </button>
      </div>
    </form>
  );
}
