"use client";

import { useEffect, useState } from "react";
import { PageHeader } from "./ui";

/** Your own PIN for running the shop by text. It's never shown again: only whether one is set. */
export function TextPin() {
  const [isSet, setIsSet] = useState<boolean | null>(null);
  const [pin, setPin] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  const call = async (init?: RequestInit) => {
    const r = await fetch("/api/admin/pin", { cache: "no-store", ...init }).catch(() => null);
    const d = await r?.json().catch(() => null);
    if (!r?.ok || typeof d?.set !== "boolean") {
      setError(typeof d?.message === "string" ? d.message : "Couldn’t reach your PIN settings. Try again.");
      return false;
    }
    setIsSet(d.set);
    setError("");
    return true;
  };
  useEffect(() => void call(), []);

  const digits = (v: string) => {
    setSaved(false);
    setError("");
    return v.replace(/\D/g, "").slice(0, 8);
  };

  return (
    <>
      <PageHeader title="Text PIN" sub="Text “admin” to Val, then this PIN, to run the shop from your phone. The PIN is yours alone." />
      {isSet !== null && (
        <form
          className="max-w-[360px] space-y-5"
          onSubmit={async (e) => {
            e.preventDefault();
            if (pin !== again) return setError("The two PINs don’t match.");
            setBusy(true);
            if (await call({ method: "PUT", body: JSON.stringify({ pin }) })) {
              setSaved(true);
              setPin("");
              setAgain("");
            }
            setBusy(false);
          }}
        >
          <p className="text-[14px] text-[var(--color-muted)]">{isSet ? "You have a PIN. Setting a new one replaces it." : "You don’t have a PIN yet."}</p>
          <div>
            <label htmlFor="pin-new" className="field-label">New PIN, 6 to 8 digits</label>
            <input id="pin-new" type="password" inputMode="numeric" autoComplete="off" className="field tnum" value={pin} onChange={(e) => setPin(digits(e.target.value))} />
          </div>
          <div>
            <label htmlFor="pin-again" className="field-label">The same PIN again</label>
            <input id="pin-again" type="password" inputMode="numeric" autoComplete="off" className="field tnum" value={again} onChange={(e) => setAgain(digits(e.target.value))} />
          </div>
          <button className="btn btn-primary h-10 px-5" disabled={busy || pin.length < 6 || again.length < 6}>{isSet ? "Replace PIN" : "Set PIN"}</button>
          {saved && <p role="status" className="text-[14px]">Saved. Text “admin” to Val to try it.</p>}
        </form>
      )}
      {error && <p role="alert" className="mt-5 text-[14px] text-[var(--color-clay)]">{error}</p>}
    </>
  );
}
