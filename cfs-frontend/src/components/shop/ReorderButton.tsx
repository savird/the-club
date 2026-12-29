"use client";

import { Repeat } from "lucide-react";
import { findProduct } from "@/lib/data";
import { canAdd } from "@/lib/stock";
import { useShop } from "./ShopState";

/** Puts what's in stock from a past order back in the cart and opens it. */
export function ReorderButton({ lines, className = "btn-text text-[14px]" }: { lines: { id: string; qty: number }[]; className?: string }) {
  const { add, setCartOpen } = useShop();
  const left = lines.filter((l) => {
    const p = findProduct(l.id);
    return !!p && canAdd(p);
  });
  if (!left.length) return <span className="text-[14px] text-[var(--color-muted)]">Out of stock</span>;
  return (
    <button
      className={className}
      onClick={() => {
        left.forEach((l) => add(l.id, l.qty, false));
        setCartOpen(true);
      }}
    >
      <Repeat size={13} className="mr-1 inline" aria-hidden />
      Reorder
    </button>
  );
}
