"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useSession } from "@/lib/session";
import { formatPhone, keepJoining } from "@/lib/account";
import { CodeForm, sendCode } from "@/components/membership/CodeForm";
import { Wordmark } from "@/components/brand";
import { SiteFooter } from "@/components/SiteChrome";

export function SignIn({ next }: { next: string }) {
  const { signedInAs, signedIn, profile } = useSession();
  const router = useRouter();
  const [phone, setPhone] = useState("");
  const [request, setRequest] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");
  const [unknown, setUnknown] = useState(false); // the number is theirs, but it has no account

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
            <h1 className="display text-[34px]">{unknown ? "No account yet" : "Sign in"}</h1>
            {unknown ? (
              <>
                <p className="mt-2 text-[14px] text-[var(--color-muted)]">{phone} isn&rsquo;t on a Val account. Your number is confirmed, so joining picks up from there.</p>
                <Link href="/join" className="btn btn-lg btn-primary mt-8 w-full">Join Val</Link>
                <button type="button" className="btn-text mt-5 text-[13px]" onClick={() => { setUnknown(false); setRequest(""); keepJoining(null); }}>Use another number</button>
              </>
            ) : (
              <>
                <p className="mt-2 text-[14px] text-[var(--color-muted)]">Val texts a code to your mobile. There&rsquo;s no password.</p>
                {signedIn && !done && (
                  <p className="mt-4 bg-[var(--color-cream)] px-3.5 py-3 text-[13px]" data-switching>
                    You&rsquo;re signed in as <span className="font-medium">{profile.first}</span>. Signing in below switches to the other account.
                  </p>
                )}
                <div className="mt-8">
                  {request ? (
                    <CodeForm
                      phone={phone}
                      request={request}
                      onRequest={setRequest}
                      onBack={() => setRequest("")}
                      onConfirmed={(c) => {
                        if (c.account) {
                          setDone(true);
                          signedInAs(c.account);
                          router.push(next);
                        } else if (c.ticket) {
                          keepJoining({ ticket: c.ticket, phone, sampleId: c.sample_id });
                          setUnknown(true);
                        }
                      }}
                    />
                  ) : (
                    <form
                      className="space-y-5"
                      onSubmit={async (e) => {
                        e.preventDefault();
                        setBusy(true);
                        setError("");
                        const r = await sendCode(phone);
                        setBusy(false);
                        if (r.request) setRequest(r.request);
                        else setError(r.message);
                      }}
                    >
                      <div>
                        <label htmlFor="phone" className="field-label">Mobile number</label>
                        <input id="phone" className="field tnum" type="tel" autoComplete="tel" required value={phone} aria-invalid={!!error} aria-describedby={error ? "phone-error" : undefined} onChange={(e) => { setPhone(formatPhone(e.target.value)); setError(""); }} />
                        {error && <p id="phone-error" role="alert" className="mt-2 text-[13px] text-[var(--color-clay)]">{error}</p>}
                      </div>
                      <button className="btn btn-lg btn-primary w-full" disabled={busy}>{busy ? "One moment…" : "Text me a code"}</button>
                    </form>
                  )}
                </div>
              </>
            )}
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
