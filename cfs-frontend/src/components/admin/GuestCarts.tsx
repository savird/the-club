"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Search } from "lucide-react";
import { money } from "@/lib/data";
import { totals } from "@/components/cart";
import { CartEditor, type CartOp } from "./CartEditor";
import { ago, itemCount, useAdmin, fullName, type GuestCart as Cart } from "./data";
import { SignupDetails } from "./SignupDetails";
import { Empty, Panel } from "./ui";

/** `guest` is false for a member's own cart, opened by the code they read out. */
type GuestCart = Cart & { guest: boolean };

const POLL_MS = 1500;
const LENGTH = 6; // cfs-backend/app/store/cart_codes.py
const clean = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, LENGTH);

/**
 * The cart of whoever is on the phone. Guests who asked for a call lately are listed; for anyone else,
 * members too, type the code they read out. It opens that one cart. Edits show on their page right away.
 */
export function GuestCarts() {
  const { now, member } = useAdmin();
  const router = useRouter();
  const code = clean(useSearchParams().get("g") ?? "");
  const [typed, setTyped] = useState(code);
  const [guests, setGuests] = useState<GuestCart[] | null>(null);
  const [problem, setProblem] = useState<{ code: string; text: string } | null>(null);
  const open = (g: string) => router.replace(g ? `/admin/calls?g=${g}` : "/admin/calls", { scroll: false });

  useEffect(() => setTyped(code), [code]);

  // a code that opened nothing isn't asked about again until it's typed again: wrong tries are limited
  const asking = problem?.code === code ? "" : code;
  const load = useCallback(async () => {
    const r = await fetch(`/api/admin/guests?code=${asking}`, { cache: "no-store" }).catch(() => null);
    if (!r?.ok) return;
    const d = (await r.json()) as { guests: GuestCart[]; problem?: string };
    setGuests(d.guests);
    if (d.problem) setProblem({ code: asking, text: d.problem });
  }, [asking]);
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
    const d = (await r?.json().catch(() => null)) as { message?: string } | null;
    await load();
    return r?.ok ? null : (d?.message ?? "That change didn’t save. Try again.");
  };

  if (!guests) return null;
  const current = guests.find((g) => g.code === code);
  const joined = current && member(current.member);

  return (
    <Panel title="Callers’ carts" className="mb-12">
      <div className="mt-5 grid gap-8 lg:grid-cols-[280px_1fr] lg:gap-12">
        <div className="min-w-0">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setProblem(null);
              open(clean(typed));
            }}
          >
            <label htmlFor="guest-code" className="text-[13px] text-[var(--color-muted)]">Cart code on their screen</label>
            <div className="mt-2 flex gap-2">
              <input
                id="guest-code"
                className="field num min-w-0 flex-1 text-[18px] tracking-[0.12em] uppercase"
                placeholder="K7PMQ4"
                value={typed}
                onChange={(e) => setTyped(clean(e.target.value))}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
              />
              <button className="btn btn-outline shrink-0 px-4" disabled={typed.length !== LENGTH} aria-label="Open this cart">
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
            <p role="alert" className="py-8 text-[14px] text-[var(--color-clay)]" data-code-problem>{problem?.text ?? "Opening…"}</p>
          ) : (
            <>
              <div className="flex items-baseline justify-between gap-4 border-b border-[var(--color-hairline)] pb-3">
                <p className="text-[15px] font-medium">
                  Cart {current.code}
                  {joined && <span className="font-normal text-[var(--color-muted)]"> · {current.guest ? "now signed in as " : ""}{fullName(joined)}</span>}
                </p>
                <p className="tnum text-[14px] text-[var(--color-muted)]">
                  {itemCount(current.cart.lines)} item{itemCount(current.cart.lines) === 1 ? "" : "s"} ·{" "}
                  <span className="text-[var(--color-ink)]">{money(totals(current.cart.lines).retail)}</span> retail
                </p>
              </div>
              <CartEditor lines={current.cart.lines} price={(p) => p.retail_price} onChange={change} />
              {!current.member && <SignupDetails key={current.code} guest={current} />}
            </>
          )}
        </div>
      </div>
    </Panel>
  );
}
