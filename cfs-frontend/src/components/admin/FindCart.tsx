"use client";

import { useState } from "react";
import Link from "next/link";
import { Search } from "lucide-react";
import { money } from "@/lib/data";
import { cartTotal, itemCount, type Line } from "./data";

type Found = { kind: string; id: string; name: string; phone: string; lines: Line[] };

/** Find a guest's cart by name, phone, email, order number or cart code, then open it. */
export function FindCart() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [found, setFound] = useState<{ q: string; carts: Found[] } | null>(null);

  return (
    <section aria-label="Find a guest’s cart" className="mb-10">
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const q = String(new FormData(e.currentTarget).get("q") ?? "").trim();
          if (!q) return;
          setBusy(true);
          setError("");
          const r = await fetch(`/api/admin/carts?q=${encodeURIComponent(q)}`, { cache: "no-store" }).catch(() => null);
          const d = await r?.json().catch(() => null);
          setBusy(false);
          if (!r?.ok) {
            setFound(null);
            return setError(d?.message ?? "Couldn’t search. Try again.");
          }
          setFound({ q, carts: d.carts });
        }}
      >
        <label htmlFor="cart-q" className="field-label">Find a guest’s cart</label>
        <div className="flex gap-3">
          <input id="cart-q" name="q" className="field min-w-0 flex-1" placeholder="Name, phone, order or cart code" autoComplete="off" enterKeyHint="search" />
          <button className="btn btn-primary shrink-0 px-5" disabled={busy}>
            <Search size={16} strokeWidth={1.7} aria-hidden /> {busy ? "Finding…" : "Find"}
          </button>
        </div>
      </form>
      <div aria-live="polite">
        {error && <p className="mt-3 text-[14px] text-[var(--color-clay)]">{error}</p>}
        {found && found.carts.length === 0 && <p className="mt-3 text-[14px] text-[var(--color-muted)]">Nobody matches “{found.q}”.</p>}
        {found && found.carts.length > 0 && (
          <ul className="mt-4 border-t border-[var(--color-hairline)]">
            {found.carts.map((c) => (
              <li key={`${c.kind}${c.id}`}>
                <Link href={c.kind === "guest" ? `/admin/calls?g=${encodeURIComponent(c.id)}` : `/admin/clients?c=${encodeURIComponent(c.id)}`} className="flex items-baseline justify-between gap-4 border-b border-[var(--color-hairline)] px-1 py-3.5 transition-colors hover:bg-[var(--color-ink)]/[0.025]">
                  <span className="min-w-0">
                    <span className="text-[15px] font-medium">{c.name}</span>
                    <span className="tnum block text-[13px] text-[var(--color-muted)]">{c.phone}</span>
                  </span>
                  <span className="tnum shrink-0 text-[14px]">{c.lines.length ? `${itemCount(c.lines)} in cart · ${money(cartTotal(c.lines))}` : "Cart empty"}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
