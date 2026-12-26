"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Search } from "lucide-react";
import { money } from "@/lib/data";
import { totals } from "@/components/cart";
import { CartEditor, type CartOp } from "./CartEditor";
import { ago, itemCount, useAdmin, fullName, type GuestCart } from "./data";
import { SignupDetails } from "./SignupDetails";
import { Empty, Panel } from "./ui";

const POLL_MS = 1500;
const clean = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 4);

/**
 * Carts of people who haven't signed in. Anyone who asked for a call lately is listed; for anyone
 * else, type the four-character code on their screen. Edits show on the guest's page right away.
 */
export function GuestCarts() {
  const { now, member } = useAdmin();
  const router = useRouter();
  const code = clean(useSearchParams().get("g") ?? "");
  const [typed, setTyped] = useState(code);
  const [guests, setGuests] = useState<GuestCart[] | null>(null);
  const [error, setError] = useState("");
  const open = (g: string) => router.replace(g ? `/admin/calls?g=${g}` : "/admin/calls", { scroll: false });

  useEffect(() => setTyped(code), [code]);

  const load = useCallback(async () => {
    const r = await fetch(`/api/admin/guests?code=${code}`, { cache: "no-store" }).catch(() => null);
    if (r?.ok) setGuests(((await r.json()) as { guests: GuestCart[] }).guests);
  }, [code]);
  useEffect(() => {
    let stop = false;
    let timer: number | undefined;
    const tick = async () => {
      if (document.visibilityState === "visible") await load();
      if (!stop) timer = window.setTimeout(tick, POLL_MS);
    };
    tick();
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, [load]);

  const change = async (op: CartOp, id: string, qty: number) => {
    const r = await fetch(`/api/admin/guests/${code}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ op, id, qty }) }).catch(() => null);
    setError(r?.ok ? "" : "That change didn’t save. Try again.");
    await load();
  };

  if (!guests) return null;
  const current = guests.find((g) => g.code === code);
  const joined = current && member(current.member);

  return (
    <Panel title="Guest carts" className="mb-12">
      <div className="mt-5 grid gap-8 lg:grid-cols-[280px_1fr] lg:gap-12">
        <div className="min-w-0">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              open(clean(typed));
            }}
          >
            <label htmlFor="guest-code" className="text-[13px] text-[var(--color-muted)]">Cart code on their screen</label>
            <div className="mt-2 flex gap-2">
              <input
                id="guest-code"
                className="field num min-w-0 flex-1 text-[18px] tracking-[0.12em] uppercase"
                placeholder="K7PM"
                value={typed}
                onChange={(e) => setTyped(clean(e.target.value))}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
              />
              <button className="btn btn-outline shrink-0 px-4" disabled={typed.length !== 4} aria-label="Open this cart">
                <Search size={15} aria-hidden /> Open
              </button>
            </div>
          </form>
          <ul className="mt-4 border-t border-[var(--color-hairline)]">
            {guests.map((g) => (
              <li key={g.code}>
                <button
                  onClick={() => open(g.code)}
                  aria-current={g.code === code}
                  className={`flex w-full items-center justify-between gap-3 border-b border-[var(--color-hairline)] px-3 py-3 text-left transition-colors ${
                    g.code === code ? "bg-[var(--color-plate)]" : "hover:bg-[var(--color-plate)]/50"
                  }`}
                >
                  <span className="min-w-0">
                    <span className="num block text-[17px] tracking-[0.08em]">{g.code}</span>
                    <span className="tnum block truncate text-[12.5px] text-[var(--color-muted)]">{g.phone || "No number given"}</span>
                  </span>
                  <span className="shrink-0 text-right text-[12.5px] text-[var(--color-muted)]">
                    <span className="tnum block">{itemCount(g.cart.lines) ? `${itemCount(g.cart.lines)} in cart` : "Cart empty"}</span>
                    <time className="block">{ago(g.at, now)}</time>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>

        <div className="min-w-0" data-guest-cart={current?.code}>
          {!code ? (
            <Empty>Pick a caller, or type the code they read out, to open their cart.</Empty>
          ) : !current ? (
            <Empty>No cart has the code {code}. Check it with them and try again.</Empty>
          ) : (
            <>
              <div className="flex items-baseline justify-between gap-4 border-b border-[var(--color-hairline)] pb-3">
                <p className="text-[15px] font-medium">
                  Cart {current.code}
                  {joined && <span className="font-normal text-[var(--color-muted)]"> · now signed in as {fullName(joined)}</span>}
                </p>
                <p className="tnum text-[14px] text-[var(--color-muted)]">
                  {itemCount(current.cart.lines)} item{itemCount(current.cart.lines) === 1 ? "" : "s"} ·{" "}
                  <span className="text-[var(--color-ink)]">{money(totals(current.cart.lines).retail)}</span> retail
                </p>
              </div>
              <CartEditor lines={current.cart.lines} price={(p) => p.retail_price} onChange={change} />
              {error && <p role="alert" className="mt-3 text-[13px] text-[var(--color-clay)]">{error}</p>}
              {!current.member && <SignupDetails key={current.code} guest={current} />}
            </>
          )}
        </div>
      </div>
    </Panel>
  );
}
