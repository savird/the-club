"use client";

import { useMemo, useRef, useState } from "react";
import { Minus, Plus, Trash2, X } from "lucide-react";
import { PRODUCTS, byId, money, type Product } from "@/lib/data";
import { ProductArt } from "@/components/ProductArt";
import type { Line } from "./data";
import { Empty } from "./ui";

export type CartOp = "add" | "set" | "remove";

/** A shopper's live cart, editable by the team: a member's (Clients) or a guest's (Calls).
 *  `price` is what one of an item costs that shopper. */
export function CartEditor({
  lines,
  price,
  onChange,
}: {
  lines: Line[];
  price: (p: Product, qty: number) => number;
  /** Answers with why it wasn't saved, if it wasn't. */
  onChange: (op: CartOp, id: string, qty: number) => Promise<unknown>;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const change = async (op: CartOp, id: string, qty = 1) => {
    setBusy(id);
    const failed = await onChange(op, id, qty);
    setError(typeof failed === "string" ? failed : "");
    setBusy(null);
  };
  return (
    <>
      {lines.length === 0 ? (
        <Empty>Nothing in the cart. Add something below and it appears on their screen right away.</Empty>
      ) : (
        <ul>
          {lines.map((l) => {
            const p = byId(l.id);
            if (!p) return null;
            return (
              <li key={l.id} className={`flex items-center gap-4 border-b border-[var(--color-hairline)] py-3.5 transition-opacity ${busy === l.id ? "opacity-55" : ""}`}>
                <span className="size-14 shrink-0 overflow-hidden bg-[var(--color-plate)]">
                  <ProductArt category={p.category} brand={p.brand} image={p.image} className="size-full" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="line-clamp-2 text-[15px] leading-snug font-medium">{p.name}</p>
                  <p className="tnum mt-0.5 text-[13px] text-[var(--color-muted)]">
                    {p.brand} · {money(price(p, l.qty))} each
                  </p>
                </div>
                <div className="flex items-center border border-[var(--color-hairline-strong)]">
                  <button className="icon-btn p-2" aria-label={`One fewer ${p.name}`} onClick={() => change("set", l.id, l.qty - 1)} disabled={!!busy}>
                    <Minus size={14} aria-hidden />
                  </button>
                  <span className="tnum w-7 text-center text-[14px]" aria-live="polite">{l.qty}</span>
                  <button className="icon-btn p-2" aria-label={`One more ${p.name}`} onClick={() => change("add", l.id, 1)} disabled={!!busy}>
                    <Plus size={14} aria-hidden />
                  </button>
                </div>
                <span className="tnum hidden w-20 text-right text-[14px] sm:block">{money(price(p, l.qty) * l.qty)}</span>
                <button className="icon-btn p-2 text-[var(--color-muted)]" aria-label={`Remove ${p.name}`} onClick={() => change("remove", l.id, 0)} disabled={!!busy}>
                  <Trash2 size={15} strokeWidth={1.6} aria-hidden />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {error && <p role="alert" className="mt-3 text-[13px] text-[var(--color-clay)]" data-cart-error>{error}</p>}
      <AddProduct onAdd={(id) => change("add", id, 1)} />
    </>
  );
}

const isOut = (p: Product) => (p.stock ? p.stock.status === "out_of_stock" : !p.in_stock);

function AddProduct({ onAdd }: { onAdd: (id: string) => void }) {
  const [q, setQ] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const hits = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (!t) return [];
    return PRODUCTS.filter((p) => `${p.name} ${p.brand} ${p.category} ${p.format}`.toLowerCase().includes(t)).slice(0, 6);
  }, [q]);
  return (
    <div className="mt-4">
      <label htmlFor="add-product" className="sr-only">Add a product to this cart</label>
      <div className="relative">
        <Plus size={15} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-[var(--color-muted)]" aria-hidden />
        <input
          id="add-product"
          ref={input}
          className="field pl-9"
          placeholder="Add a product: search flower, gummies, a brand…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          autoComplete="off"
        />
        {q && (
          <button className="icon-btn absolute top-1/2 right-2 -translate-y-1/2 p-1.5 text-[var(--color-muted)]" aria-label="Clear search" onClick={() => setQ("")}>
            <X size={14} aria-hidden />
          </button>
        )}
      </div>
      {q.trim() && (
        <ul className="border border-t-0 border-[var(--color-hairline-strong)] bg-[var(--color-raised)]">
          {hits.length === 0 && <li className="px-3 py-3 text-[14px] text-[var(--color-muted)]">No product matches “{q}”.</li>}
          {hits.map((p) => (
            <li key={p.id} className="flex items-center gap-3 border-b border-[var(--color-hairline)] px-3 py-2.5 last:border-b-0">
              <span className="size-10 shrink-0 overflow-hidden bg-[var(--color-plate)]">
                <ProductArt category={p.category} brand={p.brand} image={p.image} className="size-full" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[14px]">{p.name}</span>
                <span className="tnum block text-[12px] text-[var(--color-muted)]">
                  {p.brand} · {p.category} · {money(p.member_price)}
                  {!p.in_stock && ` · ${isOut(p) ? "Out of stock" : "Availability to be confirmed"}`}
                </span>
              </span>
              <button
                className="btn btn-sm btn-outline h-8 px-3"
                disabled={isOut(p)}
                onClick={() => {
                  onAdd(p.id);
                  setQ("");
                  input.current?.focus();
                }}
              >
                Add
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
