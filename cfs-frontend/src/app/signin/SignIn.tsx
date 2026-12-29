"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useSession } from "@/lib/session";
import type { Member } from "@/lib/data";
import { accountStep } from "@/lib/account";
import { Field, PasswordField } from "@/components/PasswordField";
import { ResetPassword } from "@/components/membership/ResetPassword";
import { Wordmark } from "@/components/brand";
import { SiteFooter } from "@/components/SiteChrome";

export function SignIn({ next }: { next: string }) {
  const { signedInAs, signedIn, profile } = useSession();
  const router = useRouter();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");
  const [resetting, setResetting] = useState(false);

  const finish = (a: Member) => {
    setDone(true);
    signedInAs(a);
    router.push(next);
  };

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
            <h1 className="display text-[34px]">{resetting ? "Set a new password" : "Sign in"}</h1>
            {signedIn && !done && (
              <p className="mt-4 bg-[var(--color-cream)] px-3.5 py-3 text-[13px]" data-switching>
                You&rsquo;re signed in as <span className="font-medium">{profile.first}</span>. Signing in below switches to the other account.
              </p>
            )}
            {resetting ? (
              <ResetPassword onDone={finish} onBack={() => setResetting(false)} />
            ) : (
              // The fields have no names, so a click before the page is ready can't put a password in the address.
              <form
                className="mt-8 space-y-5"
                noValidate
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (busy) return;
                  if (!username.trim() || !password) return setError("Enter your username and password.");
                  setBusy(true);
                  setError("");
                  const r = await accountStep<{ account: Member }>("login", { username, password });
                  setBusy(false);
                  if (r.ok && r.account) finish(r.account);
                  else setError(r.message);
                }}
              >
                <Field id="username" label="Username" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={60} value={username} aria-invalid={!!error} onChange={(e) => { setUsername(e.target.value); setError(""); }} />
                <PasswordField id="password" label="Password" autoComplete="current-password" value={password} error={error} onChange={(e) => { setPassword(e.target.value); setError(""); }} />
                <button className="btn btn-lg btn-primary w-full" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
                <button type="button" className="btn-text text-left text-[13px]" onClick={() => { setError(""); setPassword(""); setResetting(true); }}>Forgot your password, or never set one?</button>
              </form>
            )}
          </div>

          <div className="mt-8 flex items-center gap-4 text-[13px] text-[var(--color-muted)]">
            <span className="h-px flex-1 bg-[var(--color-hairline-strong)]" />
            New to Val?
            <span className="h-px flex-1 bg-[var(--color-hairline-strong)]" />
          </div>
          <Link href="/join" className="btn btn-lg btn-outline mt-5 w-full">
            Create an account
          </Link>
          <p className="mt-3 text-center text-[13px] text-[var(--color-muted)]">Or <Link href="/shop" className="btn-text">browse the shop</Link>. You can join when you check out.</p>
        </div>
      </main>
      <SiteFooter compact />
    </div>
  );
}
