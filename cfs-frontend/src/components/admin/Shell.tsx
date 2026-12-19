"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { LayoutGrid, LogOut, Navigation, Phone, Truck, Users } from "lucide-react";
import { Wordmark } from "@/components/brand";
import { ACTIVE, AdminDataProvider, needsFollowUp, useAdmin } from "./data";

/** The admin app: sign-in, then a sidebar (Dashboard, Clients, Calls, Deliveries) around each page. */
export function AdminShell({ children }: { children: ReactNode }) {
  const [state, setState] = useState<"checking" | "out" | "in">("checking");
  useEffect(() => {
    fetch("/api/admin/overview", { cache: "no-store" })
      .then((r) => setState(r.status === 401 ? "out" : "in"))
      .catch(() => setState("in"));
  }, []);
  const out = useCallback(() => setState("out"), []);

  if (state === "checking") return <div className="min-h-dvh bg-[var(--color-canvas)]" />;
  if (state === "out") return <Login onIn={() => setState("in")} />;
  return (
    <AdminDataProvider onSignedOut={out}>
      <Frame>{children}</Frame>
    </AdminDataProvider>
  );
}

const NAV = [
  { href: "/admin", label: "Dashboard", Icon: LayoutGrid },
  { href: "/admin/clients", label: "Clients", Icon: Users },
  { href: "/admin/calls", label: "Calls", Icon: Phone },
  { href: "/admin/deliveries", label: "Deliveries", Icon: Truck },
] as const;

function Frame({ children }: { children: ReactNode }) {
  const path = usePathname();
  const { data, error, signOut } = useAdmin();
  const badges: Record<string, number> = {
    "/admin/calls": data?.calls.filter(needsFollowUp).length ?? 0,
    "/admin/deliveries": data?.orders.filter((o) => ACTIVE.has(o.status)).length ?? 0,
  };
  const on = (href: string) => (href === "/admin" ? path === "/admin" : path.startsWith(href));

  return (
    <div className="min-h-dvh bg-[var(--color-canvas)] lg:grid lg:grid-cols-[248px_1fr]">
      {/* sidebar (desktop) */}
      <aside className="sticky top-0 hidden h-dvh flex-col border-r border-[var(--color-hairline)] bg-[var(--color-plate)]/45 px-5 py-7 lg:flex">
        <div className="px-2">
          <Wordmark href="/admin" />
          <p className="label-caps mt-2 text-[10.5px] text-[var(--color-muted)]">Team console</p>
        </div>
        <nav className="mt-10 flex flex-col gap-1" aria-label="Admin">
          {NAV.map(({ href, label, Icon }) => (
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
              {badges[href] > 0 && (
                <span
                  className={`tnum min-w-5 rounded-full px-1.5 text-center text-[11px] leading-5 ${
                    href === "/admin/calls" ? "bg-[var(--color-clay)] text-white" : on(href) ? "bg-[var(--color-canvas)]/20" : "bg-[var(--color-ink)]/10"
                  }`}
                >
                  {badges[href]}
                </span>
              )}
            </Link>
          ))}
        </nav>
        <a href="/driver" target="_blank" rel="noreferrer" className="mt-6 flex items-center gap-3 px-3 py-2.5 text-[14px] text-[var(--color-muted)] hover:bg-[var(--color-ink)]/[0.06]">
          <Navigation size={17} strokeWidth={1.6} aria-hidden />
          <span className="flex-1">Driver app</span>
          <span className="text-[11px]" aria-hidden>↗</span>
        </a>
        <div className="mt-auto space-y-4 border-t border-[var(--color-hairline)] px-2 pt-5">
          <Live ok={!error} />
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-[13px] text-[var(--color-muted)]">admin@rla.com</span>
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
          {NAV.map(({ href, label }) => (
            <Link
              key={href}
              href={href}
              aria-current={on(href) ? "page" : undefined}
              className={`shrink-0 px-3 py-1.5 text-[13px] ${on(href) ? "bg-[var(--color-ink)] text-[var(--color-canvas)]" : "text-[var(--color-muted)]"}`}
            >
              {label}
              {badges[href] > 0 && <span className="tnum ml-1.5 opacity-70">{badges[href]}</span>}
            </Link>
          ))}
        </nav>
      </header>

      <main className="min-w-0 px-4 pt-8 pb-24 sm:px-8 lg:px-12 lg:pt-12 xl:px-16">
        {error && (
          <p role="alert" className="mb-6 border border-[var(--color-clay)]/35 bg-[var(--color-clay)]/[0.06] px-4 py-3 text-[14px] text-[var(--color-clay)]">
            {error}
          </p>
        )}
        <div className="mx-auto max-w-[1280px]">{data ? children : <p className="text-[var(--color-muted)]">Loading…</p>}</div>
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

function Login({ onIn }: { onIn: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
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
            const f = new FormData(e.currentTarget);
            setBusy(true);
            const r = await fetch("/api/admin/login", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ email: f.get("email"), password: f.get("password") }),
            }).catch(() => null);
            setBusy(false);
            if (r?.ok) return onIn();
            setError((await r?.json().catch(() => null))?.message ?? "Couldn’t sign in. Try again.");
          }}
        >
          <div className="lg:hidden">
            <Wordmark href="/admin" />
          </div>
          <h1 className="display mt-8 text-[40px] leading-none lg:mt-0">Team sign in</h1>
          <p className="mt-3 text-[15px] text-[var(--color-muted)]">For the Club team only.</p>
          <div className="mt-10 space-y-5">
            <div>
              <label htmlFor="a-email" className="field-label">Email</label>
              <input id="a-email" name="email" type="email" autoComplete="username" className="field" required aria-invalid={!!error} onChange={() => setError("")} />
            </div>
            <div>
              <label htmlFor="a-pw" className="field-label">Password</label>
              <input id="a-pw" name="password" type="password" autoComplete="current-password" className="field" required aria-invalid={!!error} onChange={() => setError("")} />
              {error && (
                <p role="alert" className="mt-2 text-[13px] text-[var(--color-clay)]">
                  {error}
                </p>
              )}
            </div>
            <button className="btn btn-lg btn-primary w-full" disabled={busy}>
              {busy ? "Signing in…" : "Sign in"}
            </button>
          </div>
        </form>
      </main>
    </div>
  );
}
