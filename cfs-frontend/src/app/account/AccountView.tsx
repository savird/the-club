"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { money } from "@/lib/data";
import { useSession } from "@/lib/session";
import { fetchHistory, saveAddress, type History } from "@/lib/account";
import { ReorderButton } from "@/components/shop/ReorderButton";
import { SiteFooter } from "@/components/SiteChrome";
import { ShopHeader } from "@/components/shop/ShopHeader";
import { SignedInOnly } from "@/components/SignedInOnly";
import { AddressSearch } from "@/components/shop/AddressSearch";

function Row({ label, value, action, onAction }: { label: string; value: React.ReactNode; action?: string; onAction?: () => void }) {
  return (
    <div className="grid grid-cols-[140px_1fr_auto] items-baseline gap-4 border-t border-[var(--color-hairline)] py-4 max-sm:grid-cols-[1fr_auto]">
      <dt className="text-[14px] text-[var(--color-muted)] max-sm:col-span-2">{label}</dt>
      <dd>{value}</dd>
      {action ? <button type="button" className="btn-text text-[14px]" onClick={onAction}>{action}</button> : <span />}
    </div>
  );
}

const STATUS: Record<string, string> = { confirmed: "Confirmed", packed: "Packed", out: "Out for delivery", delivered: "Delivered", canceled: "Canceled" };

export function AccountView() {
  const { profile: me, memberId, signedInAs } = useSession();
  const [changing, setChanging] = useState(false);
  const [error, setError] = useState("");
  // undefined: loading · null: couldn't be loaded
  const [history, setHistory] = useState<History | null | undefined>(undefined);
  useEffect(() => {
    if (!memberId) return;
    let stop = false;
    setHistory(undefined);
    fetchHistory().then((h) => !stop && setHistory(h));
    return () => {
      stop = true;
    };
  }, [memberId]);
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
        {!!history?.saved && <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-2 bg-[var(--color-ivory)] text-[var(--color-canvas)] px-8 py-7" data-saved>
          <p className="display text-[52px] leading-none">{money(history.saved)}</p>
          <p className="max-w-[48ch] text-[15px] leading-snug opacity-75">
            saved with the Member Discount and other offers since {me.since}.
          </p>
        </div>}

        <div className="mt-14 grid gap-16 lg:grid-cols-12">
          <div className="space-y-16 lg:col-span-7">
            <section aria-labelledby="profile">
              <h2 id="profile" className="display mb-4 text-[30px]">Profile</h2>
              <dl>
                <Row label="Email" value={me.email} />
                {me.username && <Row label="Username" value={me.username} />}
                <Row label="Mobile" value={<span className="tnum">{me.phone}</span>} />
                <Row label="Delivery address" value={me.addresses[0]?.line ?? "None yet"} action={changing ? "Cancel" : me.addresses.length ? "Change" : "Add"} onAction={() => setChanging((c) => !c)} />
                {changing && (
                  <div className="pb-5">
                    <AddressSearch
                      autoFocus
                      label="New delivery address"
                      onCancel={() => setChanging(false)}
                      onPick={async (found) => {
                        const r = await saveAddress(found);
                        setError(r.ok ? "" : r.message);
                        if (!r.ok || !r.addresses) return;
                        signedInAs({ ...me, addresses: r.addresses });
                        setChanging(false);
                      }}
                    />
                    {error && <p role="alert" className="mt-2 text-[14px] text-[var(--color-clay)]">{error}</p>}
                  </div>
                )}
                <Row label="ID" value="Verified at sign-up" />
              </dl>
            </section>

            <section aria-labelledby="orders">
              <h2 id="orders" className="display mb-4 text-[30px]">Past orders</h2>
              {history === null && <p className="text-[var(--color-muted)]">Your orders couldn&rsquo;t be loaded. Refresh to try again.</p>}
              {history && !history.orders.length && <p className="text-[var(--color-muted)]">No orders yet. <Link href="/shop" className="btn-text">Browse the shop</Link></p>}
              <ul>
                {history?.orders.map((o) => (
                  <li key={o.id} className="grid grid-cols-[1fr_auto] gap-x-6 gap-y-1 border-t border-[var(--color-hairline)] py-5">
                    <p className="font-medium">{o.items.join(", ")}</p>
                    <p className="num row-span-2 text-right text-[22px] text-[var(--color-brass)]">{money(o.total)}</p>
                    <p className="tnum text-[14px] text-[var(--color-muted)]">
                      {new Date(o.placed_at * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/Phoenix" })} · {o.id} · {STATUS[o.status] ?? o.status}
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

        </div>
      </main>
      </SignedInOnly>
      <SiteFooter />
    </div>
  );
}
