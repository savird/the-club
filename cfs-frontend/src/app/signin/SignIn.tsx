"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Lock } from "lucide-react";
import { useSession } from "@/lib/session";
import { PasswordField } from "@/components/PasswordField";
import { Wordmark } from "@/components/brand";
import { SiteFooter } from "@/components/SiteChrome";

export function SignIn({ next }: { next: string }) {
  const { signIn, signedIn, profile } = useSession();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  return (
    <div className="flex min-h-dvh flex-col">
      <div className="bar border-b border-[var(--color-hairline)]">
        <div className="container-club flex h-[76px] items-center">
          <Wordmark href="/shop" />
        </div>
      </div>

      <main className="flex flex-1 items-start justify-center px-4 pt-14 pb-20 sm:pt-20">
        <div className="w-full max-w-[420px]">
          <div className="border border-[var(--color-hairline-strong)] bg-[var(--color-raised)] p-7 sm:p-10">
            <h1 className="display text-[34px]">Sign in</h1>
            <p className="mt-2 text-[14px] text-[var(--color-muted)]">Welcome back to Val.</p>
            {signedIn && !busy && (
              <p className="mt-4 bg-[var(--color-cream)] px-3.5 py-3 text-[13px]" data-switching>
                You&rsquo;re signed in as <span className="font-medium">{profile.first}</span>. Signing in below switches to the other account.
              </p>
            )}

            <form
              className="mt-8 space-y-5"
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                if (!signIn(String(f.get("login") ?? ""), String(f.get("password") ?? ""))) {
                  setError("That email or password doesn’t match a Val account.");
                  return;
                }
                setError("");
                setBusy(true);
                setTimeout(() => router.push(next), 450);
              }}
            >
              <div>
                <label htmlFor="email" className="field-label">Email or mobile number</label>
                <input id="email" name="login" className="field" type="text" inputMode="email" autoComplete="username" aria-invalid={!!error} aria-describedby={error ? "pw-error" : undefined} onChange={() => setError("")} required />
              </div>
              <PasswordField
                id="pw"
                name="password"
                label="Password"
                labelEnd={<button type="button" className="btn-text mb-1.5 text-[13px] text-[var(--color-muted)]">Forgot it?</button>}
                autoComplete="current-password"
                error={error}
                onChange={() => setError("")}
                required
              />
              <button className="btn btn-lg btn-primary w-full" disabled={busy}>
                {busy ? (
                  <span className="size-4 animate-spin rounded-full border-2 border-[var(--color-on-brass)]/30 border-t-[var(--color-on-brass)]" aria-hidden />
                ) : (
                  <Lock size={16} aria-hidden />
                )}
                {busy ? "Signing in…" : "Sign in"}
              </button>
            </form>

            <p className="mt-5 text-[12px] leading-relaxed text-[var(--color-faint)]">
              Demo accounts only. Sign in with your Val email or mobile number; nothing leaves this browser.
            </p>
          </div>

          <div className="mt-8 flex items-center gap-4 text-[13px] text-[var(--color-muted)]">
            <span className="h-px flex-1 bg-[var(--color-hairline-strong)]" />
            New to Val?
            <span className="h-px flex-1 bg-[var(--color-hairline-strong)]" />
          </div>
          <Link href="/shop" className="btn btn-lg btn-outline mt-5 w-full">
            Start shopping
          </Link>
          <p className="mt-3 text-center text-[13px] text-[var(--color-muted)]">Browse freely. You&rsquo;ll join when you check out.</p>
        </div>
      </main>
      <SiteFooter compact />
    </div>
  );
}
