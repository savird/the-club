"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Eye, ThumbsDown, ThumbsUp } from "lucide-react";
import { BANK_CONNECTED, MEMBER_SAVED, PAST_ORDERS, PERSONA, money } from "@/lib/data";
import { useMember } from "@/lib/session";
import { ReorderButton } from "@/components/shop/ReorderButton";
import { SiteFooter } from "@/components/SiteChrome";
import { ShopHeader } from "@/components/shop/ShopHeader";
import { SignedInOnly } from "@/components/SignedInOnly";
import { AddressSearch } from "@/components/shop/AddressSearch";
import { loadOtherAddress, saveOtherAddress } from "@/lib/otherAddress";

function Row({ label, value, action, onAction }: { label: string; value: React.ReactNode; action?: string; onAction?: () => void }) {
  return (
    <div className="grid grid-cols-[140px_1fr_auto] items-baseline gap-4 border-t border-[var(--color-hairline)] py-4 max-sm:grid-cols-[1fr_auto]">
      <dt className="text-[14px] text-[var(--color-muted)] max-sm:col-span-2">{label}</dt>
      <dd>{value}</dd>
      {action ? <button type="button" className="btn-text text-[14px]" onClick={onAction}>{action}</button> : <span />}
    </div>
  );
}

export function AccountView() {
  const me = useMember();
  // Delivery address typed in here or at checkout (suggested as you type), kept in this browser.
  const [address, setAddress] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);
  useEffect(() => setAddress(loadOtherAddress()?.line ?? null), [me.email]);
  return (
    <div className="min-h-dvh">
      <ShopHeader />
      <SignedInOnly>
      <main className="container-club pt-12 pb-24">
        <h1 className="display text-[44px] sm:text-[52px]">
          {me.first} {me.last}
        </h1>
        <p className="mt-2 text-[var(--color-muted)]">
          Member since {me.since} · {me.plan}
        </p>
        <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-2 bg-[var(--color-ivory)] text-[var(--color-canvas)] px-8 py-7" data-saved>
          <p className="display text-[52px] leading-none">{money(MEMBER_SAVED)}</p>
          <p className="max-w-[48ch] text-[15px] leading-snug opacity-75">
            saved as a member since {me.since.split(" ")[0]}, across {PAST_ORDERS.length} orders. Delivery was free every time.
          </p>
        </div>

        <div className="mt-14 grid gap-16 lg:grid-cols-12">
          <div className="space-y-16 lg:col-span-7">
            <section aria-labelledby="profile">
              <h2 id="profile" className="display mb-4 text-[30px]">Profile</h2>
              <dl>
                <Row label="Email" value={me.email} action="Edit" />
                <Row label="Mobile" value={<span className="tnum">{me.phone}</span>} action="Edit" />
                <Row label="Delivery address" value={address ?? me.address} action={changing ? "Cancel" : "Change"} onAction={() => setChanging((c) => !c)} />
                {changing && (
                  <div className="pb-5">
                    <AddressSearch
                      autoFocus
                      label="New delivery address"
                      onCancel={() => setChanging(false)}
                      onPick={(found) => {
                        setAddress(saveOtherAddress(found).line);
                        setChanging(false);
                      }}
                    />
                  </div>
                )}
                {BANK_CONNECTED && <Row label="Pay with" value={<span className="tnum">{me.bank}</span>} action="Change" />}
                <Row label="ID" value="Verified at sign-up" />
              </dl>
            </section>

            <section aria-labelledby="orders">
              <h2 id="orders" className="display mb-4 text-[30px]">Past orders</h2>
              <ul>
                {PAST_ORDERS.map((o) => (
                  <li key={o.id} className="grid grid-cols-[1fr_auto] gap-x-6 gap-y-1 border-t border-[var(--color-hairline)] py-5">
                    <p className="font-medium">{o.items.join(", ")}</p>
                    <p className="num row-span-2 text-right text-[22px] text-[var(--color-brass)]">{money(o.total)}</p>
                    <p className="tnum text-[14px] text-[var(--color-muted)]">
                      {o.date} · {o.id} · Delivered
                    </p>
                    <div className="col-span-2 mt-2 flex gap-5">
                      <ReorderButton lines={o.lines} />
                      <Link href={`/orders/${o.id}`} className="btn-text text-[14px] text-[var(--color-muted)]">Details</Link>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          </div>

          <aside className="lg:col-span-4 lg:col-start-9" aria-labelledby="prefs">
            <div className="rounded-[var(--radius-panel)] border border-[var(--color-hairline)] bg-[var(--color-raised)] p-7">
              <h2 id="prefs" className="display text-[28px]">What {PERSONA.name} knows</h2>
              <p className="mt-2 flex items-center gap-2 text-[13px] text-[var(--color-muted)]">
                <Eye size={14} aria-hidden /> {PERSONA.name} reads this before every conversation.
              </p>
              <h3 className="mt-7 flex items-center gap-2 text-[14px] font-medium">
                <ThumbsUp size={15} strokeWidth={1.5} className="text-[var(--color-brass)]" aria-hidden /> Likes
              </h3>
              <ul className="mt-3 space-y-2 text-[15px] text-[var(--color-ivory)]/85">
                {me.likes.map((l) => <li key={l}>{l}</li>)}
              </ul>
              <h3 className="mt-7 flex items-center gap-2 text-[14px] font-medium">
                <ThumbsDown size={15} strokeWidth={1.5} className="text-[var(--color-muted)]" aria-hidden /> Dislikes
              </h3>
              <ul className="mt-3 space-y-2 text-[15px] text-[var(--color-ivory)]/85">
                {me.dislikes.map((l) => <li key={l}>{l}</li>)}
              </ul>
              <button className="btn btn-outline mt-8 w-full">Edit preferences</button>
            </div>
          </aside>
        </div>
      </main>
      </SignedInOnly>
      <SiteFooter />
    </div>
  );
}
