"use client";

import { useState } from "react";
import Link from "next/link";
import { JoinArrival } from "@/components/JoinTransition";
import { PERSONA } from "@/lib/data";
import { useSession, useMember } from "@/lib/session";
import { ValAvatar, Wordmark } from "@/components/brand";
import { JoinChat } from "@/components/JoinChat";
import { MembershipFlow } from "@/components/membership/MembershipFlow";

export default function Join() {
  const me = useMember();
  const { signedIn, ready } = useSession();
  const [done, setDone] = useState(false);

  return (
    <div className="grid min-h-dvh grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
      {/* Atmosphere panel */}
      <aside className="relative hidden overflow-hidden lg:sticky lg:top-0 lg:block lg:h-dvh lg:self-start" aria-hidden>
        <div className="absolute inset-0 flex flex-col bg-[#171614] px-12 py-12 text-[#FAF9F6]">
          <div className="flex min-h-0 flex-1 flex-col justify-center overflow-hidden pb-8">
            <JoinChat />
          </div>
          <p className="display max-w-[14ch] text-[56px] leading-[1.02]">Join Val.</p>
          <p className="mt-5 max-w-[36ch] text-[15px] text-[#FAF9F6]/80">
            A few minutes: a username and password, your ID and a plan. We don’t keep the photos of your ID.
          </p>
        </div>
      </aside>

      <JoinArrival contentId="join-content" />
      <div id="join-content" className="flex min-h-dvh flex-col">
        <header className="flex h-[76px] items-center justify-between px-5 sm:px-10">
          <Wordmark href="/shop" />
          {!done && (
            <Link href="/shop" className="nav-link smallcaps text-[var(--color-muted)]">
              Back to the shop
            </Link>
          )}
        </header>

        <main className="flex flex-1 flex-col px-5 pt-6 pb-10 sm:px-10 lg:px-16">
          {!ready ? null : !done && !signedIn ? (
            <MembershipFlow signInHref="/signin?next=/shop" onDone={() => setDone(true)} />
          ) : (
            <div className="max-w-[560px] animate-[fade-up_300ms_var(--ease-out)_both] pt-4">
              <ValAvatar size={88} status />
              <h1 className="display mt-8 text-[48px] sm:text-[60px]">{done ? "Welcome to Val" : "You’re already a member"}, {me.first}.</h1>
              <div className="mt-6 max-w-[52ch] space-y-4 text-[17px] leading-relaxed text-[var(--color-ivory)]/90">
                <p>
                  I&rsquo;m {PERSONA.name}, your concierge. The Member Discount is now on across the shop. Tell me what you&rsquo;re after and
                  I&rsquo;ll find it, fill your cart and have it brought to your door.
                </p>
              </div>
              <Link href="/shop" className="btn btn-lg btn-primary mt-10">
                Start shopping
              </Link>
            </div>
          )}
        </main>
        <footer className="border-t border-[var(--color-hairline)] px-5 py-5 text-[13px] text-[var(--color-muted)] sm:px-10">
          Members must be 21 or older.
        </footer>
      </div>
    </div>
  );
}
