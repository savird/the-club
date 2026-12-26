"use client";

import { useState } from "react";
import type { GuestCart } from "./data";

/**
 * Help a caller sign up: fill in what they say out loud, and it's offered on their own screen. Only
 * these three. There's no box here for a password, ID or bank, and the backend refuses them.
 */
export function SignupDetails({ guest }: { guest: GuestCart }) {
  const d = guest.details ?? {};
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <form
      className="mt-10 border-t border-[var(--color-hairline)] pt-6"
      onSubmit={async (e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const body = Object.fromEntries(["name", "email", "mobile"].map((k) => [k, String(f.get(k) ?? "").trim()]).filter(([, v]) => v));
        setBusy(true);
        const r = await fetch(`/api/admin/guests/${guest.code}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
        setBusy(false);
        setNote(r?.ok ? { ok: true, text: "Sent. They’ll see it on the sign-up page and can use it or change it." } : { ok: false, text: "That didn’t send. Check the email and the 10-digit mobile, then try again." });
      }}
    >
      <h3 className="text-[15px] font-medium">Help them sign up</h3>
      <p className="mt-1 text-[13px] text-[var(--color-muted)]">
        Their password, ID and bank go in on their own screen. Never ask for those on the phone.
      </p>
      <div className="mt-5 grid gap-4 sm:grid-cols-3">
        {(
          [
            ["name", "Full name", "text", d.name],
            ["email", "Email", "email", d.email],
            ["mobile", "Mobile", "tel", d.mobile ?? guest.phone.replace(/^\+1/, "")],
          ] as const
        ).map(([k, label, type, value]) => (
          <div key={k} className="min-w-0">
            <label htmlFor={`su-${k}`} className="field-label">{label}</label>
            <input id={`su-${k}`} name={k} type={type} className="field" defaultValue={value ?? ""} autoComplete="off" />
          </div>
        ))}
      </div>
      <button className="btn btn-sm btn-primary mt-5 h-10 px-5" disabled={busy}>{busy ? "Sending…" : "Send to their screen"}</button>
      {note && <p role="status" className={`mt-3 text-[13px] ${note.ok ? "text-[var(--color-sage)]" : "text-[var(--color-clay)]"}`}>{note.text}</p>}
    </form>
  );
}
