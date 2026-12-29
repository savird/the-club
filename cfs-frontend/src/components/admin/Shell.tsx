"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { LogOut } from "lucide-react";
import { Wordmark } from "@/components/brand";
import { AdminDataProvider, useAdmin } from "./data";
import { VIEWS, isOn, type View } from "./views";

/** The admin app: sign-in, then a sidebar (views.ts) around each page. */
export function AdminShell({ state, children }: { state: "in" | "out" | "unknown"; children: ReactNode }) {
  const router = useRouter();
  const lookAgain = useCallback(() => router.refresh(), [router]); // the server checks, and sends the page or the sign-in
  useEffect(() => {
    if (state !== "unknown") return;
    const t = setInterval(lookAgain, 4000);
    return () => clearInterval(t);
  }, [state, lookAgain]);

  if (state === "unknown") return <p role="alert" className="grid min-h-dvh place-items-center bg-[var(--color-canvas)] px-6 text-[15px]">Couldn’t check your sign-in. Trying again…</p>;
  if (state === "out") return <Login onIn={lookAgain} />;
  return (
    <AdminDataProvider onSignedOut={lookAgain}>
      <Frame>{children}</Frame>
    </AdminDataProvider>
  );
}

function Frame({ children }: { children: ReactNode }) {
  const path = usePathname();
  const { data, error, signOut } = useAdmin();
  const allowed = (v: View) => !!data?.me.actions.includes(v.action);
  const views = VIEWS.filter(allowed);
  const on = (href: string) => isOn(href, path);
  const badge = (v: View) => (data && v.badge ? v.badge(data) : 0);
  const here = VIEWS.find((v) => on(v.href));

  return (
    <div className="min-h-dvh bg-[var(--color-canvas)] lg:grid lg:grid-cols-[248px_1fr]">
      {/* sidebar (desktop) */}
      <aside className="sticky top-0 hidden h-dvh flex-col border-r border-[var(--color-hairline)] bg-[var(--color-plate)]/45 px-5 py-7 lg:flex">
        <div className="px-2">
          <Wordmark href="/admin" />
          <p className="label-caps mt-2 text-[10.5px] text-[var(--color-muted)]">Team console</p>
        </div>
        <nav className="mt-10 flex flex-col gap-1" aria-label="Admin">
          {views.map((v) => { const { href, label, Icon } = v; return (
            <Link
              key={href}
              href={href}
              aria-current={on(href) ? "page" : undefined}
              className={`group flex items-center gap-3 px-3 py-2.5 text-[14px] transition-colors ${
                on(href) ? "bg-[var(--color-ink)] text-[var(--color-canvas)]" : "text-[var(--color-ink)] hover:bg-[var(--color-ink)]/[0.06]"
              }`}
            >
              <Icon size={17} strokeWidth={1.6} aria-hidden />
              <span className="flex-1">{label}</span>
              {badge(v) > 0 && (
                <span
                  className={`tnum min-w-5 rounded-full px-1.5 text-center text-[11px] leading-5 ${
                    v.alert ? "bg-[var(--color-clay)] text-white" : on(href) ? "bg-[var(--color-canvas)]/20" : "bg-[var(--color-ink)]/10"
                  }`}
                >
                  {badge(v)}
                </span>
              )}
            </Link>
          ); })}
        </nav>
        <div className="mt-auto space-y-4 border-t border-[var(--color-hairline)] px-2 pt-5">
          <Live ok={!error} />
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-[13px] text-[var(--color-muted)]">{data?.me.name}</span>
            <button className="icon-btn p-2 text-[var(--color-muted)]" onClick={signOut} aria-label="Sign out" title="Sign out">
              <LogOut size={16} strokeWidth={1.6} aria-hidden />
            </button>
          </div>
        </div>
      </aside>

      {/* top bar (phones and tablets) */}
      <header className="sticky top-0 z-30 border-b border-[var(--color-hairline)] bg-[var(--color-canvas)]/95 backdrop-blur lg:hidden">
        <div className="flex h-14 items-center gap-3 px-4">
          <Wordmark href="/admin" />
          <div className="ml-auto flex items-center gap-2">
            <Live ok={!error} />
            <button className="icon-btn p-2 text-[var(--color-muted)]" onClick={signOut} aria-label="Sign out">
              <LogOut size={16} strokeWidth={1.6} aria-hidden />
            </button>
          </div>
        </div>
        <nav className="flex gap-1 overflow-x-auto px-2 pb-2" aria-label="Admin">
          {views.map((v) => { const { href, label } = v; return (
            <Link
              key={href}
              href={href}
              aria-current={on(href) ? "page" : undefined}
              className={`shrink-0 px-3 py-1.5 text-[13px] ${on(href) ? "bg-[var(--color-ink)] text-[var(--color-canvas)]" : "text-[var(--color-muted)]"}`}
            >
              {label}
              {badge(v) > 0 && <span className="tnum ml-1.5 opacity-70">{badge(v)}</span>}
            </Link>
          ); })}
        </nav>
      </header>

      <main className="min-w-0 px-4 pt-8 pb-24 sm:px-8 lg:px-12 lg:pt-12 xl:px-16">
        {error && (
          <p role="alert" className="mb-6 border border-[var(--color-clay)]/35 bg-[var(--color-clay)]/[0.06] px-4 py-3 text-[14px] text-[var(--color-clay)]">
            {error}
          </p>
        )}
        <div className="mx-auto max-w-[1280px]">{!data ? <p className="text-[var(--color-muted)]">Loading…</p> : here && !allowed(here) ? <p>Your role can’t open this page. Ask an owner.</p> : children}</div>
      </main>
    </div>
  );
}

function Live({ ok }: { ok: boolean }) {
  return (
    <span className="flex items-center gap-2 text-[12px] text-[var(--color-muted)]" aria-live="polite">
      <span className="relative flex size-2" aria-hidden>
        {ok && <span className="absolute inset-0 animate-ping rounded-full bg-[var(--color-sage)] opacity-60" />}
        <span className={`relative size-2 rounded-full ${ok ? "bg-[var(--color-sage)]" : "bg-[var(--color-clay)]"}`} />
      </span>
      {ok ? "Live" : "Reconnecting…"}
    </span>
  );
}

/** Sign in with an approved number and the code Val texts to it. */
function Login({ onIn }: { onIn: () => void }) {
  const [phone, setPhone] = useState("");
  const [request, setRequest] = useState(""); // the code request, sent back with the code
  const sent = !!request;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");

  const post = async (step: "code" | "verify", body: unknown) => {
    setBusy(true);
    setError("");
    setNote("");
    const r = await fetch(`/api/admin/auth/${step}`, { method: "POST", body: JSON.stringify(body) }).catch(() => null);
    const d = await r?.json().catch(() => null);
    setBusy(false);
    if (!r?.ok) setError(typeof d?.message === "string" ? d.message : "Couldn’t sign in. Check the number and try again.");
    return r?.ok ? (d as { request?: string }) : null;
  };

  return (
    <div className="grid min-h-dvh bg-[var(--color-canvas)] lg:grid-cols-[1fr_1.1fr]">
      <div className="hidden flex-col justify-between bg-[var(--color-ink)] p-12 text-[var(--color-canvas)] lg:flex">
        <Wordmark href="/admin" className="[&_*]:!text-[var(--color-canvas)]" />
        <div>
          <p className="label-caps text-[11px] opacity-70">Team console</p>
          <p className="display mt-4 max-w-[14ch] text-[56px] leading-[1.02]">Every member, cart and call in one place.</p>
        </div>
        <p className="text-[13px] opacity-60">Changes you make here reach members’ screens within a second.</p>
      </div>
      <main className="flex items-center justify-center px-4 py-16">
        <form
          className="w-full max-w-[400px]"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!sent) {
              const r = await post("code", { phone });
              if (r?.request) setRequest(r.request);
              return;
            }
            const code = String(new FormData(e.currentTarget).get("code") ?? "");
            if (await post("verify", { phone, request, code })) onIn();
          }}
        >
          <div className="lg:hidden">
            <Wordmark href="/admin" />
          </div>
          <h1 className="display mt-8 text-[40px] leading-none lg:mt-0">Team sign in</h1>
          <p className="mt-3 text-[15px] text-[var(--color-muted)]">
            {sent ? `If ${phone} is on the team list, Val just texted it a 6-digit code.` : "For the Val team only. Val texts a code to your number."}
          </p>
          <div className="mt-10 space-y-5">
            {sent ? (
              <div>
                <label htmlFor="a-code" className="field-label">Code</label>
                <input key="code" id="a-code" name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} className="field tnum" required autoFocus aria-invalid={!!error} onChange={() => setError("")} />
              </div>
            ) : (
              <div>
                <label htmlFor="a-phone" className="field-label">Mobile number</label>
                <input key="phone" id="a-phone" name="phone" type="tel" autoComplete="tel" className="field tnum" required value={phone} aria-invalid={!!error} onChange={(e) => { setPhone(e.target.value); setError(""); }} />
              </div>
            )}
            {error && <p role="alert" className="text-[13px] text-[var(--color-clay)]">{error}</p>}
            {note && <p role="status" className="text-[13px] text-[var(--color-muted)]">{note}</p>}
            <button className="btn btn-lg btn-primary w-full" disabled={busy}>
              {busy ? "One moment…" : sent ? "Sign in" : "Text me a code"}
            </button>
            {sent && (
              <div className="flex justify-between">
                <button type="button" className="btn-text text-[13px]" onClick={() => { setRequest(""); setError(""); setNote(""); }}>Use another number</button>
                <button type="button" className="btn-text text-[13px]" disabled={busy} onClick={async () => { const r = await post("code", { phone }); if (r?.request) { setRequest(r.request); setNote("If 30 seconds have passed since the last code, a new one is on its way."); } }}>Send a new code</button>
              </div>
            )}
          </div>
        </form>
      </main>
    </div>
  );
}
