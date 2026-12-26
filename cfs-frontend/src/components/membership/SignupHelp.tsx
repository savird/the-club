"use client";

import { useEffect, useState } from "react";
import { useGuest } from "@/lib/guest";

export type SignupSuggestion = { name?: string; email?: string; mobile?: string };

const POLL_MS = 2000;
const pretty = (d: string) => `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;

/**
 * On the guest's own sign-up page: the name, email or mobile someone on the team typed in for them
 * during a call. Nothing goes into the form until the guest taps "Use these". It only reads: what the
 * guest types, passwords and bank details included, is never sent from here.
 */
export function SignupHelp({ onUse }: { onUse: (d: SignupSuggestion) => void }) {
  const guest = useGuest();
  const [found, setFound] = useState<SignupSuggestion | null>(null);
  const [handled, setHandled] = useState("");
  const id = guest?.id;

  useEffect(() => {
    if (!id) return;
    let stop = false;
    let timer: number | undefined;
    const tick = async () => {
      if (document.visibilityState === "visible") {
        const r = await fetch("/api/val/guests/details", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ guest: id }), cache: "no-store" }).catch(() => null);
        const d = r?.ok ? ((await r.json().catch(() => null)) as { details: SignupSuggestion } | null) : null;
        if (d && !stop) setFound(d.details);
      }
      if (!stop) timer = window.setTimeout(tick, POLL_MS);
    };
    tick();
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, [id]);

  const key = JSON.stringify(found ?? {});
  const rows = found ? ([["Name", found.name], ["Email", found.email], ["Mobile", found.mobile && pretty(found.mobile)]] as const).filter(([, v]) => v) : [];
  if (!id || !rows.length || handled === key) return null;

  return (
    <section aria-label="From the Val team" aria-live="polite" data-signup-help className="mb-8 border border-[var(--color-hairline-strong)] p-5">
      <p className="text-[15px] font-medium">From the Val team</p>
      <dl className="mt-3 space-y-1.5 text-[14px]">
        {rows.map(([k, v]) => (
          <div key={k} className="flex gap-4">
            <dt className="w-16 shrink-0 text-[var(--color-muted)]">{k}</dt>
            <dd className="min-w-0 break-words">{v}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-4 flex items-center gap-5">
        <button type="button" className="btn btn-sm btn-primary h-10 px-5" onClick={() => { onUse(found!); setHandled(key); }}>Use these</button>
        <button type="button" className="btn-text text-[14px]" onClick={() => setHandled(key)}>No thanks</button>
      </div>
      <p className="mt-4 text-[13px] text-[var(--color-muted)]">Enter your password, ID and bank yourself, here. We’ll never ask for them on the phone.</p>
    </section>
  );
}
