"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { SlidersHorizontal, X } from "lucide-react";
import { BRANDS, EFFECTS, PERSONA, PRODUCTS } from "@/lib/data";
import { DeliveryNote } from "@/components/DeliveryNote";
import { canAdd } from "@/lib/stock";
import { ProductCard } from "@/components/shop/ProductCard";

const PAGE = 48; // cards shown at first, and added by each "Show more"
const TOP_PRICE = 80; // the slider's right end: no limit

type Sort = "featured" | "price-asc" | "price-desc" | "rating";

function Filters({
  effects,
  toggleEffect,
  brands,
  toggleBrand,
  maxPrice,
  setMaxPrice,
  inStock,
  setInStock,
}: {
  effects: string[];
  toggleEffect: (e: string) => void;
  brands: string[];
  toggleBrand: (b: string) => void;
  maxPrice: number;
  setMaxPrice: (n: number) => void;
  inStock: boolean;
  setInStock: (v: boolean) => void;
}) {
  const priceId = useId(); // the drawer and the sidebar are both on the page
  return (
    <div className="space-y-8">
      <fieldset>
        <legend className="text-[13px] font-medium">Effect</legend>
        <div className="mt-3 flex flex-wrap gap-2">
          {EFFECTS.map((e) => (
            <label key={e} className="cursor-pointer">
              <input type="checkbox" className="peer sr-only" checked={effects.includes(e)} onChange={() => toggleEffect(e)} />
              <span className="chip h-8 text-[12.5px] peer-checked:border-[var(--color-ivory)] peer-checked:bg-[var(--color-ivory)] peer-checked:text-[var(--color-canvas)] peer-focus-visible:outline-1 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--color-ivory)]">
                {e}
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset>
        <legend className="text-[13px] font-medium">Brand</legend>
        <ul className="-mx-1 mt-3 max-h-[260px] space-y-1 overflow-y-auto px-1">
          {BRANDS.map((b) => (
            <li key={b}>
              <label className="flex cursor-pointer items-center gap-3 py-1 text-[14px] text-[var(--color-ivory)]/85">
                <input type="checkbox" className="size-4 accent-[var(--color-brass)]" checked={brands.includes(b)} onChange={() => toggleBrand(b)} />
                {b}
              </label>
            </li>
          ))}
        </ul>
      </fieldset>

      <div>
        <label htmlFor={priceId} className="flex items-baseline justify-between text-[13px] font-medium">
          Max price <span className="num text-[14px]">{maxPrice < TOP_PRICE ? `$${maxPrice}` : "Any"}</span>
        </label>
        <input id={priceId} type="range" min={10} max={TOP_PRICE} value={maxPrice} onChange={(e) => setMaxPrice(+e.target.value)} className="mt-3 w-full accent-[var(--color-brass)]" />
        <div className="tnum mt-1 flex justify-between text-[12px] text-[var(--color-faint)]">
          <span>$10</span>
          <span>${TOP_PRICE}+</span>
        </div>
      </div>

      <label className="flex cursor-pointer items-center gap-3 text-[14px]">
        <input type="checkbox" className="size-4 accent-[var(--color-brass)]" checked={inStock} onChange={(e) => setInStock(e.target.checked)} />
        In stock only
      </label>
    </div>
  );
}

export function ShopGrid({ category, q }: { category: string | null; q: string }) {
  const [effects, setEffects] = useState<string[]>([]);
  const [brands, setBrands] = useState<string[]>([]);
  const [maxPrice, setMaxPrice] = useState(TOP_PRICE);
  const [inStock, setInStock] = useState(false);
  const [sort, setSort] = useState<Sort>("featured");
  const [drawer, setDrawer] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const closeDrawer = useCallback(() => {
    setDrawer(false);
    requestAnimationFrame(() => opener.current?.focus({ preventScroll: true }));
  }, []);

  const toggle = (list: string[], set: (v: string[]) => void) => (v: string) =>
    set(list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  const items = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const out = PRODUCTS.filter(
      (p) =>
        (!category || p.category === category) &&
        (!needle || [p.name, p.brand, p.category, p.strain_type, ...p.flavor, ...p.effects].join(" ").toLowerCase().includes(needle)) &&
        (effects.length === 0 || effects.some((e) => p.effects.includes(e.toLowerCase()))) &&
        (brands.length === 0 || brands.includes(p.brand)) &&
        (maxPrice >= TOP_PRICE || p.member_price <= maxPrice) &&
        (!inStock || canAdd(p)),
    );
    if (sort === "price-asc") out.sort((a, b) => a.member_price - b.member_price);
    if (sort === "price-desc") out.sort((a, b) => b.member_price - a.member_price);
    if (sort === "rating") out.sort((a, b) => b.rating - a.rating);
    return out;
  }, [category, q, effects, brands, maxPrice, inStock, sort]);

  // a new search or filter starts again from the first page
  const listKey = items.map((p) => p.id).join();
  const [more, setMore] = useState({ key: "", pages: 1 });
  const shown = PAGE * (more.key === listKey ? more.pages : 1);

  const filterCount = effects.length + brands.length + (maxPrice < TOP_PRICE ? 1 : 0) + (inStock ? 1 : 0);
  const clear = () => {
    setEffects([]);
    setBrands([]);
    setMaxPrice(TOP_PRICE);
    setInStock(false);
  };
  const filterProps = {
    effects,
    toggleEffect: toggle(effects, setEffects),
    brands,
    toggleBrand: toggle(brands, setBrands),
    maxPrice,
    setMaxPrice,
    inStock,
    setInStock,
  };
  const heading = q ? `Results for “${q}”` : category ?? "Shop everything";

  return (
    <div className="mx-auto flex w-full max-w-[1600px] gap-14 px-4 pt-12 pb-32 sm:px-8 sm:pt-16 lg:px-12">
      <aside className="hidden w-[220px] shrink-0 lg:block" aria-label="Filters">
        <div className="sticky top-[160px]">
          <div className="flex items-baseline justify-between">
            <h2 className="display text-[26px]">Refine</h2>
            {filterCount > 0 && (
              <button onClick={clear} className="btn-text text-[13px] text-[var(--color-muted)]">
                Clear
              </button>
            )}
          </div>
          <div className="mt-6">
            <Filters {...filterProps} />
          </div>
        </div>
      </aside>

      <main className="min-w-0 flex-1">
        <div className="flex flex-wrap items-end justify-between gap-6 border-b border-[var(--color-hairline)] pb-8">
          <div>
            <h1 className="display animate-[fade-up_700ms_var(--ease-out)_both] text-[44px] leading-none sm:text-[64px]">{heading}</h1>
            <p className="mt-4 text-[13px] text-[var(--color-muted)]">
              {items.length} {items.length === 1 ? "result" : "results"} · free delivery*
            </p>
            <DeliveryNote className="mt-1.5 max-w-[60ch]" />
          </div>
          <div className="flex items-center gap-2">
            <button ref={opener} className="btn btn-sm btn-outline lg:hidden" onClick={() => setDrawer(true)}>
              <SlidersHorizontal size={13} strokeWidth={1.5} aria-hidden /> Filters{filterCount > 0 && ` (${filterCount})`}
            </button>
            <label htmlFor="sort" className="sr-only">Sort by</label>
            <select id="sort" value={sort} onChange={(e) => setSort(e.target.value as Sort)} className="field h-10 w-auto text-[13px]">
              <option value="featured">Featured</option>
              <option value="price-asc">Price: low to high</option>
              <option value="price-desc">Price: high to low</option>
              <option value="rating">Member rating</option>
            </select>
          </div>
        </div>

        {items.length === 0 ? (
          <div className="mt-16 text-center">
            <p className="display text-[30px]">Nothing on the shelf matches that.</p>
            <p className="mt-1 text-[14px] text-[var(--color-muted)]">Try fewer filters, or ask {PERSONA.name}.</p>
            <div className="mt-5 flex justify-center gap-3">
              <button className="btn btn-sm btn-outline" onClick={clear}>Clear filters</button>
              <Link href="/shop" className="btn btn-sm btn-outline">See everything</Link>
            </div>
          </div>
        ) : (
          <ul key={listKey} className="mt-12 grid grid-cols-2 gap-x-4 gap-y-14 sm:gap-x-6 md:grid-cols-3 xl:grid-cols-4">
            {items.slice(0, shown).map((p, i) => (
              // results ease in one after another whenever the filters change
              <li key={p.id} className="flex animate-[fade-up_700ms_var(--ease-out)_both]" style={{ animationDelay: `${Math.min(i % PAGE, 12) * 45}ms` }}>
                <ProductCard p={p} />
              </li>
            ))}
          </ul>
        )}
        {items.length > shown && (
          <div className="mt-16 text-center">
            <p className="tnum text-[13px] text-[var(--color-muted)]">{shown} of {items.length}</p>
            <button className="btn btn-outline mt-4" onClick={() => setMore({ key: listKey, pages: shown / PAGE + 1 })} data-show-more>
              Show more
            </button>
          </div>
        )}
      </main>

      {drawer && (
        <FilterDrawer count={items.length} onClear={clear} onClose={closeDrawer}>
          <Filters {...filterProps} />
        </FilterDrawer>
      )}
    </div>
  );
}

/** The filters on a phone or tablet. While it's open the page behind stays still and the keyboard stays inside. */
function FilterDrawer({ count, onClear, onClose, children }: { count: number; onClear: () => void; onClose: () => void; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const html = document.documentElement, before = html.style.overflow;
    html.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") return onClose();
      if (e.key !== "Tab" || !root.current) return;
      const all = [...root.current.querySelectorAll<HTMLElement>('button:not([tabindex="-1"]), input')];
      const first = all[0], last = all[all.length - 1], inside = root.current.contains(document.activeElement);
      if (e.shiftKey ? !inside || document.activeElement === first : !inside || document.activeElement === last) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    };
    // turned sideways or widened, the filters are beside the products and this is hidden
    const desktop = window.matchMedia("(min-width: 1024px)");
    window.addEventListener("keydown", onKey);
    desktop.addEventListener("change", onClose);
    return () => {
      html.style.overflow = before;
      window.removeEventListener("keydown", onKey);
      desktop.removeEventListener("change", onClose);
    };
  }, [onClose]);

  return (
    <div ref={root} className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label="Filters">
      <button className="absolute inset-0 animate-[fade-in_300ms_var(--ease-out)_both] bg-[#111111]/30" onClick={onClose} aria-label="Close" tabIndex={-1} />
      <div className="absolute inset-y-0 left-0 flex w-[320px] max-w-[88vw] animate-[fade-up_220ms_var(--ease-out)_both] flex-col bg-[var(--color-canvas)]">
        <div className="flex items-center justify-between px-5 pt-4">
          <h2 className="display text-[28px]">Refine</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close" autoFocus>
            <X size={18} strokeWidth={1.25} />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-5">{children}</div>
        <div className="flex gap-3 border-t border-[var(--color-hairline)] p-4 pb-[max(16px,env(safe-area-inset-bottom))]">
          <button className="btn btn-outline flex-1" onClick={onClear}>Clear</button>
          <button className="btn btn-primary flex-1" onClick={onClose}>Show {count}</button>
        </div>
      </div>
    </div>
  );
}
