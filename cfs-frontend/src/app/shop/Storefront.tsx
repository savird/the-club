"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Repeat } from "lucide-react";
import {
  BOX, CATEGORIES, MEMBER_SAVE_PCT, PERSONA, PRODUCTS,
  byId, findProduct, money, plateCutout, type Product,
} from "@/lib/data";
import { fetchHistory, type History } from "@/lib/account";
import { canAdd, inStockFirst } from "@/lib/stock";
import { itemTotals } from "@/lib/pricing";
import { BoxMeter } from "@/components/cart";
import { useSession, useMember } from "@/lib/session";
import { ValAvatar } from "@/components/brand";
import { ProductArt } from "@/components/ProductArt";
import { ProductCard } from "@/components/shop/ProductCard";
import { ScrollHint } from "@/components/shop/ScrollHint";
import { useShop } from "@/components/shop/ShopState";
import { DeliveryNote } from "@/components/DeliveryNote";
import { RevealOnScroll } from "@/components/LandingMotion";

/** `still`: already in place when the page opens, instead of easing in on scroll. */
function Rail({ id, title, note, href, linkLabel = "View all", items, limit = 8, still = false }: { id: string; title: string; note?: string; href?: string; linkLabel?: string; items: Product[]; limit?: number; still?: boolean }) {
  return (
    <section aria-labelledby={id} data-reveal={still ? undefined : ""}>
      <div className="flex items-end justify-between gap-6 border-t border-[var(--color-hairline)] pt-7">
        <div>
          <h2 id={id} className="display text-[30px] leading-none sm:text-[40px]">{title}</h2>
          {note && <p className="mt-3 text-[13px] text-[var(--color-muted)]">{note}</p>}
        </div>
        {href && (
          <Link href={href} className="nav-link smallcaps shrink-0">
            {linkLabel}
          </Link>
        )}
      </div>
      <ul className="mt-10 grid grid-cols-2 gap-x-4 gap-y-14 sm:gap-x-6 lg:grid-cols-4">
        {items.slice(0, limit).map((p, i) => (
          <li key={p.id} data-reveal-child style={{ ["--i" as string]: i % 4 }} className="flex">
            <ProductCard p={p} />
          </li>
        ))}
      </ul>
    </section>
  );
}

const panel = "flex flex-col border-t border-[var(--color-ivory)] pt-6";
const panelTitle = "display text-[26px] leading-tight";

function Thumb({ id }: { id: string }) {
  const p = byId(id);
  return (
    <span className="h-14 w-11 shrink-0 overflow-hidden">
      <ProductArt category={p.category} brand={p.brand} image={p.image} className="size-full" />
    </span>
  );
}

/** Members who have ordered before: their last order again in one tap, and what member prices have saved them. */
function ForYou() {
  const me = useMember();
  const { add, setCartOpen } = useShop();
  const [history, setHistory] = useState<History | null>(null);
  useEffect(() => {
    let stop = false;
    fetchHistory().then((h) => !stop && setHistory(h));
    return () => {
      stop = true;
    };
  }, [me.id]);

  const last = history?.orders.find((o) => o.status !== "canceled");
  const usual = last?.lines.filter((l) => {
    const p = findProduct(l.id);
    return !!p && !p.retired && canAdd(p);
  }) ?? [];
  if (!history || !last || !usual.length) return null;

  return (
    <section aria-label={`For ${me.first}`} className="grid gap-12 lg:grid-cols-[1.6fr_1fr] lg:gap-14">
      <div className={panel} data-usual>
        <h2 className={panelTitle}>Your usual</h2>
        <ul className="mt-4 space-y-3">
          {usual.map((l) => (
            <li key={l.id} className="flex items-center gap-3">
              <Thumb id={l.id} />
              <span className="min-w-0">
                <span className="block truncate text-[14px] font-medium">{byId(l.id).name}</span>
                <span className="tnum block text-[12px] text-[var(--color-muted)]">
                  {l.qty > 1 ? `${l.qty} × ` : ""}{money(byId(l.id).member_price)}
                </span>
              </span>
            </li>
          ))}
        </ul>
        <p className="mt-4 text-[13px] text-[var(--color-muted)]">Last ordered {new Date(last.placed_at * 1000).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "America/Phoenix" })}</p>
        <div className="mt-auto max-w-[420px] pt-4">
          <button
            className="btn btn-primary w-full"
            onClick={() => {
              usual.forEach((l) => add(l.id, l.qty, false));
              setCartOpen(true);
            }}
            data-reorder
          >
            <Repeat size={13} strokeWidth={1.5} aria-hidden /> Reorder · {money(itemTotals(usual).items)}
          </button>
          <p className="mt-2.5 text-center text-[12px] text-[var(--color-muted)]">
            Or text {PERSONA.name} &ldquo;the usual, tonight&rdquo;
          </p>
        </div>
      </div>

      <div className="flex flex-col bg-[var(--color-ivory)] text-[var(--color-canvas)] p-7" data-saved>
        <h2 className="display text-[26px] leading-tight">Your membership</h2>
        <p className="display mt-6 text-[56px] leading-none">{money(history.saved)}</p>
        <p className="mt-3 text-[14px] leading-snug opacity-75">saved with member prices and discounts since {me.since}.</p>
        <Link href="/account" className="btn-text smallcaps mt-auto self-start pt-6">
          See your orders
        </Link>
      </div>
    </section>
  );
}

/** The Box: any three items, an extra discount. Fills as the cart does. */
function BoxBand() {
  const { lines } = useShop();
  return (
    <section aria-labelledby="the-box" data-reveal className="grid items-center gap-8 bg-[var(--color-cream)] px-6 py-10 sm:px-12 sm:py-14 md:grid-cols-[1fr_minmax(320px,420px)]">
      <div>
        <h2 id="the-box" className="display text-[32px] leading-tight sm:text-[44px]">
          The Box: any {BOX.size} items, {BOX.pct}% off.
        </h2>
        <p className="mt-4 max-w-[52ch] text-[14px] leading-relaxed text-[var(--color-muted)]">
          Mix flower, vapes, edibles, anything on the shelf. Members already pay {MEMBER_SAVE_PCT}% less; a full box takes another {BOX.pct}% off the order.
        </p>
      </div>
      <BoxMeter lines={lines} className="bg-[var(--color-canvas)]" />
    </section>
  );
}

/** The house band: a still life of the range, chosen by hand (not the best-seller list).
 *  x is the centre across the picture, h the height as a share of it; later items stand in front. */
const GUEST_STILL = [
  // h can pass 100: each cut-out has clear space around the product, and the edges are clipped
  { id: "flw-001", x: 21, h: 92, y: 4 },
  { id: "edb-003", x: 47, h: 124, y: -10 },
  { id: "vap-033", x: 76, h: 96, y: -8 },
];

/** The house range, one category at a time, so the rail never repeats the Flower rail below it. */
function houseMix() {
  const house = inStockFirst(PRODUCTS.filter((p) => p.house_brand));
  const order = ["Edibles", "Concentrates", "Flower"];
  const queues = order.map((c) => house.filter((p) => p.category === c));
  const out: Product[] = [];
  while (queues.some((q) => q.length)) queues.forEach((q) => q.length && out.push(q.shift()!));
  return out;
}

/** The house range: three pieces standing together on the tan, each one a way into its page, and the way to all of it. */
function HouseBand() {
  return (
    <section aria-labelledby="house" className="val-hero grid items-stretch md:grid-cols-[1fr_1.4fr]">
      <div className="flex flex-col items-start justify-center px-6 pt-12 pb-4 sm:px-12 md:py-16">
        <h2 id="house" className="display text-[34px] leading-[1.05] sm:text-[48px]">Sun-grown in Arizona</h2>
        <Link href="/shop" className="btn btn-primary mt-7" data-shop-everything>Shop everything</Link>
      </div>
      <div className="relative min-h-[300px] overflow-hidden sm:min-h-[420px]">
        {GUEST_STILL.map(({ id, x, h, y }, i) => {
          const p = findProduct(id);
          return p && (
            <Link
              key={id}
              href={`/shop/${id}`}
              aria-label={p.name}
              className="absolute aspect-[4/5] -translate-x-1/2"
              style={{ left: `${x}%`, bottom: `${y}%`, height: `${h}%`, zIndex: i }}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={plateCutout(p.image)} alt="" loading="lazy" className="size-full object-contain drop-shadow-[0_26px_26px_rgb(70_48_22/0.3)]" />
            </Link>
          );
        })}
      </div>
    </section>
  );
}

/** Val, her words, and the way to the products. Fits one phone screen between the header and the bottom bar. */
function ValHero() {
  const me = useMember();
  const { member, signedIn } = useSession();
  return (
    <section className="val-hero" aria-label={`Welcome from ${PERSONA.name}`} data-hero>
      <h1 className="sr-only">{PERSONA.name}: shop cannabis for delivery</h1>
      {/* 165, 117 and 125px are the header's height at each width; 76px is the phone's bottom bar */}
      <div className="mx-auto flex min-h-[calc(100svh-165px-76px)] max-w-[1600px] flex-col sm:min-h-[calc(100svh-165px)] md:min-h-[min(calc(100svh-117px-128px),760px)] lg:min-h-[min(calc(100svh-125px-128px),760px)]">
        <div className="grid flex-1 items-center gap-x-10 px-4 pt-4 pb-2 sm:px-8 sm:pt-10 md:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] md:py-10 lg:gap-x-20 lg:px-12">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/img/val/val.jpg"
            alt={`${PERSONA.name}, your concierge`}
            width={512}
            height={512}
            fetchPriority="high"
            data-val-portrait
            className="aspect-[1/0.96] h-[clamp(96px,19svh,260px)] w-auto object-cover object-top max-md:mb-4 md:order-2 md:h-auto md:w-full md:max-w-[480px] md:justify-self-end"
          />
          <div>
            <figure>
              <blockquote className="display max-w-[15ch] text-[clamp(31px,9vw,46px)] leading-[1.04] tracking-[-0.015em] [text-indent:-0.42em] max-md:pl-[0.42em] md:text-[clamp(46px,5.4vw,80px)]" data-val-quote>
                &ldquo;Tell us what you want, we bring it to your door.&rdquo;
              </blockquote>
              <figcaption className="display-italic mt-2 text-[20px] leading-none text-[var(--color-muted)] max-md:pl-[13px] sm:text-[24px] md:mt-6">&ndash; {PERSONA.name}</figcaption>
            </figure>
            <div className="relative z-10 mt-4 flex flex-wrap items-center gap-x-8 gap-y-3 max-md:pl-[13px] md:mt-9">
              <a href="#products" className="btn btn-lg btn-primary" data-start-shopping>Start Shopping</a>
              {!signedIn && <Link href="/signin?next=/" className="btn-text text-[14px] max-sm:hidden">Already a member? Sign in</Link>}
            </div>
            <p className="mt-6 max-w-[46ch] text-[14px] text-[var(--color-muted)] max-md:hidden">
              {member ? `Welcome back, ${me.first}. Your member prices are on.` : `Browse and fill your cart. Join at checkout and every price drops ${MEMBER_SAVE_PCT}%, with free delivery.*`}
            </p>
            {!member && <DeliveryNote className="mt-2 max-w-[52ch] max-md:hidden" />}
          </div>
        </div>
        <div className="sticky bottom-[76px] flex justify-center sm:bottom-2">
          <ScrollHint href="#products" />
        </div>
      </div>
    </section>
  );
}

export function Storefront() {
  const { member } = useSession();
  const { setChatOpen } = useShop();
  const best = inStockFirst([...PRODUCTS].sort((a, b) => b.review_count * b.rating - a.review_count * a.rating)).slice(0, 8);
  const house = houseMix();

  return (
    <div className="pb-32">
      <RevealOnScroll />
      <ValHero />

      <div className="mx-auto w-full max-w-[1600px] space-y-28 px-4 pt-8 sm:space-y-36 sm:px-8 sm:pt-12 lg:px-12">
        <div id="products" className="scroll-mt-[180px] md:scroll-mt-36">
          <Rail id="rail-best" title="Best sellers" note="Most ordered by members this month" href="/shop" linkLabel="Shop everything" items={best} still />
        </div>

        {member && <ForYou />}

        {/* Departments: an index of the shelf */}
        <section aria-labelledby="departments" data-reveal>
          <h2 id="departments" className="display border-t border-[var(--color-hairline)] pt-7 text-[30px] leading-none sm:text-[40px]">
            The shelf
          </h2>
          <ul className="mt-10 grid grid-cols-2 gap-x-4 gap-y-10 sm:grid-cols-3 sm:gap-x-6 xl:grid-cols-7">
            {CATEGORIES.map((c, i) => {
              const p = PRODUCTS.find((x) => x.category === c.name)!;
              return (
                <li key={c.name} data-reveal-child style={{ ["--i" as string]: i }}>
                  <Link href={`/shop?category=${encodeURIComponent(c.name)}`} className="group block">
                    <span className="plate plate-cut">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={plateCutout(p.image)} alt="" loading="lazy" />
                    </span>
                    <span className="mt-4 flex items-baseline justify-between gap-3">
                      <span className="display nav-link py-0 text-[22px]">{c.name}</span>
                      <span className="tnum text-[12px] text-[var(--color-muted)]">{c.count}</span>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>

        <BoxBand />

        <div>
          <HouseBand />
          <ul className="mt-10 grid grid-cols-2 gap-x-4 gap-y-14 sm:gap-x-6 lg:grid-cols-4">
            {house.slice(0, 4).map((p) => (
              <li key={p.id} className="flex">
                <ProductCard p={p} />
              </li>
            ))}
          </ul>
        </div>

        {/* Val: one quiet line, not a widget */}
        <section aria-label={`Ask ${PERSONA.name}`} data-reveal className="border-y border-[var(--color-hairline)] py-16 text-center sm:py-24">
          <div className="flex justify-center"><ValAvatar size={56} status /></div>
          <p className="display mx-auto mt-7 max-w-[20ch] text-[34px] leading-[1.1] sm:text-[48px]">Not sure where to start?</p>
          <p className="mx-auto mt-4 max-w-[46ch] text-[15px] text-[var(--color-muted)]">
            Tell {PERSONA.name} the occasion. She&rsquo;ll pick a few, explain them plainly and fill your cart.
          </p>
          <button onClick={() => setChatOpen(true)} className="btn btn-outline mt-9">
            Ask {PERSONA.name}
          </button>
        </section>

        {CATEGORIES.map((c) => (
          <Rail
            key={c.name}
            id={`rail-${c.name}`}
            title={c.name}
            href={`/shop?category=${encodeURIComponent(c.name)}`}
            items={PRODUCTS.filter((p) => p.category === c.name)}
            limit={4}
          />
        ))}
      </div>
    </div>
  );
}
