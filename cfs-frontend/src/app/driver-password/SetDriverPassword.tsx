"use client";

import { useEffect, useState } from "react";

const OFFLINE = "Couldn’t reach Val. Try again.";

async function send(body: { token: string; password?: string }) {
  const r = await fetch("/api/driver-password", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
  const d = await r?.json().catch(() => null);
  return { ok: !!r?.ok, gone: r?.status === 404 || r?.status === 422, name: d?.name as string | undefined, message: typeof d?.message === "string" ? d.message : OFFLINE };
}

/** Behind the one-time link Val texts to staff. The token is after the # in the address, so no server ever logs it. */
export function SetDriverPassword() {
  const [token, setToken] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [state, setState] = useState<"checking" | "ready" | "gone" | "done">("checking");

  useEffect(() => {
    const t = window.location.hash.slice(1);
    setToken(t);
    void send({ token: t }).then((r) => {
      setName(r.name ?? "");
      setError(r.ok || r.gone ? "" : r.message);
      setState(r.ok ? "ready" : "gone");
    });
  }, []);

  return (
    <main className="mx-auto min-h-[70vh] w-full max-w-[420px] px-6 py-20">
      {state === "checking" && <p className="text-[var(--color-muted)]">Checking the link…</p>}
      {state === "gone" && (
        <>
          <h1 className="display text-[32px] leading-tight">This link doesn’t work</h1>
          <p className="mt-3 text-[15px] text-[var(--color-muted)]">{error || "It has expired or was already used. Text Val for a new one."}</p>
        </>
      )}
      {state === "done" && (
        <>
          <h1 className="display text-[32px] leading-tight">Password set</h1>
          <p className="mt-3 text-[15px] text-[var(--color-muted)]">{name} can sign in to the driver app with it now. Any phone they were signed in on is signed out.</p>
        </>
      )}
      {state === "ready" && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            const r = await send({ token, password });
            setBusy(false);
            if (r.ok) {
              setPassword("");
              setState("done");
            } else if (r.gone) setState("gone");
            else setError(r.message);
          }}
        >
          <h1 className="display text-[32px] leading-tight">Set {name}’s password</h1>
          <p className="mt-3 text-[15px] text-[var(--color-muted)]">For the driver app. At least 8 characters, with a letter and a number.</p>
          <label htmlFor="driver-pw" className="field-label mt-8 block">New password</label>
          <input id="driver-pw" type={show ? "text" : "password"} autoComplete="new-password" className="field" value={password} aria-describedby={error ? "driver-pw-error" : undefined}
            onChange={(e) => { setPassword(e.target.value); setError(""); }} />
          <label className="mt-3 flex items-center gap-2 text-[14px] text-[var(--color-muted)]">
            <input type="checkbox" className="accent-[var(--color-ink)]" checked={show} onChange={(e) => setShow(e.target.checked)} />
            Show it
          </label>
          {error && <p id="driver-pw-error" role="alert" className="mt-4 text-[14px] text-[var(--color-clay)]">{error}</p>}
          <button className="btn btn-primary mt-6 h-11 px-6" disabled={busy || password.length < 8}>{busy ? "Saving…" : "Set password"}</button>
        </form>
      )}
    </main>
  );
}
