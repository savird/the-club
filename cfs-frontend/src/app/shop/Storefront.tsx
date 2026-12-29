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
import { ClubSeal } from "@/components/shop/Price";
import { ScrollHint } from "@/components/shop/ScrollHint";
import { useShop } from "@/components/shop/ShopState";
import { DeliveryNote } from "@/components/DeliveryNote";
import { RevealOnScroll } from "@/components/LandingMotion";

function Rail({ id, title, note, href, items, limit = 8 }: { id: string; title: string; note?: string; href?: string; items: Product[]; limit?: number }) {
  return (
    <section aria-labelledby={id} data-reveal>
      <div className="flex items-end justify-between gap-6 border-t border-[var(--color-hairline)] pt-7">
        <div>
          <h2 id={id} className="display text-[30px] leading-none sm:text-[40px]">{title}</h2>
          {note && <p className="mt-3 text-[13px] text-[var(--color-muted)]">{note}</p>}
        </div>
        {href && (
          <Link href={href} className="nav-link smallcaps shrink-0">
            View all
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
        <p className="mt-3 text-[14px] leading-snug opacity-75">saved with the Member Discount and other offers since {me.since}.</p>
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

/** The hero: a still life of the house range, chosen by hand (not the best-seller list).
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

/** Three house pieces standing together on the tan, each one a way into its page. The way into
 *  the house sits above them: at the bottom, "Speak to someone" and "Ask Val" covered it on load. */
function GuestStill() {
  return (
    <div className="relative min-h-[440px] overflow-hidden sm:min-h-[600px]">
      <div className="absolute inset-x-0 top-36 bottom-0 lg:top-20">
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
              <img
                src={plateCutout(p.image)}
                alt=""
                className="size-full animate-[fade-up_1100ms_var(--ease-out)_both] object-contain drop-shadow-[0_26px_26px_rgb(70_48_22/0.3)]"
                style={{ animationDelay: `${200 + i * 140}ms` }}
              />
            </Link>
          );
        })}
      </div>
      <Link
        href="/shop"
        data-shop-everything
        className="group absolute inset-x-0 top-0 z-10 flex items-end justify-between gap-6 p-6 max-lg:flex-col max-lg:items-start max-lg:gap-2 text-[#111111] sm:p-8 lg:pr-[max(2rem,calc(50vw-800px+3rem))]"
      >
        <span className="display block leading-tight">
          <span className="block text-[24px] font-bold sm:text-[28px]">Copperstate Farms</span>
          <span className="block text-[21px] whitespace-nowrap sm:text-[26px] lg:text-[22px] xl:text-[26px]" data-sun-grown>Sungrown in Snowflake, Arizona</span>
        </span>
        <span className="nav-link smallcaps shrink-0">Shop everything</span>
      </Link>
    </div>
  );
}

export function Storefront() {
  const me = useMember();
  const { member, signedIn } = useSession();
  const { setChatOpen } = useShop();
  const best = inStockFirst([...PRODUCTS].sort((a, b) => b.review_count * b.rating - a.review_count * a.rating)).slice(0, 8);
  const house = houseMix();

  return (
    <div className="pb-32">
      <RevealOnScroll />
      {/* The picture
          runs to the right edge of the screen; the words stay on the page's 1600px column. */}
      <section className="val-hero">
        <div className="grid items-stretch lg:grid-cols-[1.1fr_1fr]">
          {/* the same height signed in or out: sized for the guest copy, which runs a line longer */}
          <div className="flex min-h-[520px] flex-col justify-center px-5 py-12 max-sm:justify-start max-sm:pt-6 sm:min-h-[670px] sm:px-12 sm:py-24 lg:min-h-[720px] lg:pr-16 lg:pl-[max(4rem,calc(50vw-800px+4rem))] xl:pr-24 xl:pl-[max(6rem,calc(50vw-800px+6rem))]">
            <p className="flex animate-[fade-in_900ms_var(--ease-out)_both] items-center gap-2.5 text-[12px] text-[var(--color-muted)]">
              <ClubSeal /> {member ? `Member Discount is on · you save ${MEMBER_SAVE_PCT}%` : `Open to browse · members save ${MEMBER_SAVE_PCT}%`}
            </p>
            <h1 className="display mt-7 max-w-[15ch] text-[42px] max-sm:mt-4 max-sm:text-[36px] leading-[1.02] tracking-[-0.015em] sm:text-[60px] xl:text-[72px]">
              <span className="rise"><span data-val-quote>&ldquo;Tell us what you want, we bring it to your door.&rdquo;</span></span>
            </h1>
            <p className="display-italic mt-4 flex animate-[fade-in_900ms_var(--ease-out)_both] items-center gap-3 text-[22px] leading-none text-[var(--color-muted)] sm:mt-5 sm:text-[26px]" data-val-by>
              &ndash; {PERSONA.name} <ValAvatar size={44} />
            </p>
            <p className="mt-7 max-w-[44ch] max-sm:order-1 animate-[fade-up_1000ms_var(--ease-out)_400ms_both] text-[15px] leading-relaxed text-[var(--color-muted)] sm:text-[16px]">
              {member
                ? `Welcome back, ${me.first}. Every price below is your Val Price. ${PERSONA.name} remembers what you like and can reorder in one message.`
                : `Browse the whole shelf and fill your cart. Join at checkout and every price drops ${MEMBER_SAVE_PCT}%, with free delivery.*`}
            </p>
            {!member && <DeliveryNote className="mt-3 max-w-[52ch] max-sm:order-1 animate-[fade-up_1000ms_var(--ease-out)_460ms_both]" />}
            <div className="mt-10 flex max-sm:mt-6 max-sm:gap-x-5 animate-[fade-up_1000ms_var(--ease-out)_540ms_both] flex-wrap items-center gap-x-9 gap-y-4">
              <a href="#products" className="btn btn-lg btn-primary" data-start-shopping>
                Start Shopping
              </a>
              <ScrollHint href="#products" className="sm:hidden" />
            </div>
            {!signedIn && (
              <p className="mt-8 text-[13px] text-[var(--color-muted)]">
                Already a member?{" "}
                <Link href="/signin?next=/shop" className="text-[var(--color-ivory)] underline decoration-[var(--color-ivory)]/30 underline-offset-4 hover:decoration-[var(--color-ivory)]">
                  Sign in
                </Link>
              </p>
            )}
          </div>

          <GuestStill />
        </div>
        <div className="pointer-events-none sticky bottom-2 z-10 -mt-9 flex justify-center max-sm:hidden">
          <ScrollHint href="#products" className="pointer-events-auto" />
        </div>
      </section>

      <div className="mx-auto w-full max-w-[1600px] space-y-28 px-4 pt-20 sm:space-y-36 sm:px-8 sm:pt-28 lg:px-12">
        {member && <ForYou />}

        {/* Departments: an index of the shelf */}
        <section id="products" aria-labelledby="departments" className="scroll-mt-[180px] md:scroll-mt-36">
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

        <div id="best" className="scroll-mt-36">
          <Rail id="rail-best" title="Best sellers" note="Most ordered by members this month" items={best} />
        </div>

        {BOX.pct > 0 && <BoxBand />}

        <Rail id="rail-house" title="From Copperstate Farms" note="Grown and made in Arizona" href="/shop?q=Copperstate" items={house} limit={4} />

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
