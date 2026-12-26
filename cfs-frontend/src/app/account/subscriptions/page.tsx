"use client";

import { DeliveryNote } from "@/components/DeliveryNote";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, CalendarDays, ChevronDown, Landmark, MessageCircle, Repeat, SkipForward, Undo2, X } from "lucide-react";
import { PERSONA, SUBSCRIBE, byId, everyLabel, money, subscribePrice } from "@/lib/data";
import { SiteFooter } from "@/components/SiteChrome";
import { ShopHeader } from "@/components/shop/ShopHeader";
import { SignedInOnly } from "@/components/SignedInOnly";
import { ProductArt } from "@/components/ProductArt";
import { arrives, longDate, useSubscriptions, type Subscription } from "@/lib/subscriptions";
import { useSession } from "@/lib/session";

export default function Subscriptions() {
  const { subs, pct, update, cancel } = useSubscriptions();
  const toMulti = Math.max(0, SUBSCRIBE.multi_at - subs.length);

  // Upcoming deliveries, Amazon style: items arriving the same day travel together.
  const byDate = new Map<string, Subscription[]>();
  for (const s of [...subs].sort((a, b) => arrives(a).localeCompare(arrives(b)))) {
    byDate.set(arrives(s), [...(byDate.get(arrives(s)) ?? []), s]);
  }
  const dates = [...byDate.keys()];
  const lineTotal = (s: Subscription) => subscribePrice(byId(s.id).member_price, pct) * s.qty;

  return (
    <div className="min-h-dvh">
      <ShopHeader />
      <SignedInOnly>
        <main className="container-club pt-12 pb-24">
          <p className="flex items-center gap-2 text-[13px] font-medium tracking-[0.1em] text-[var(--color-brass)] uppercase">
            <Repeat size={15} aria-hidden /> Subscribe &amp; Save
          </p>
          <h1 className="display mt-2 text-[44px] sm:text-[52px]">Your subscriptions</h1>
          <p className="mt-2 max-w-[60ch] text-[var(--color-muted)]">
            Each item arrives on its own schedule at the member price, then {pct}% off. Change how often, skip a delivery or cancel anytime.
          </p>

          {/* the rate, and how to reach the higher one */}
          <div data-subscribe-rate className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-3 rounded-none bg-[var(--color-brass)]/[0.09] px-5 py-4 ring-1 ring-[var(--color-brass)]/30">
            <p className="num text-[40px] leading-none text-[var(--color-brass)]">{pct}%</p>
            <div className="min-w-[220px] flex-1">
              <p className="font-medium">{toMulti ? `You're saving ${pct}% on every subscribed delivery` : `You've unlocked ${SUBSCRIBE.pct_multi}% off`}</p>
              <p className="text-[14px] text-[var(--color-muted)]">
                {toMulti
                  ? `Subscribe to ${toMulti} more item${toMulti === 1 ? "" : "s"} to save ${SUBSCRIBE.pct_multi}% on all of them.`
                  : `${SUBSCRIBE.multi_at} or more subscriptions take ${SUBSCRIBE.pct_multi}% off every one.`}
              </p>
            </div>
            <div className="flex gap-1.5" aria-hidden>
              {Array.from({ length: SUBSCRIBE.multi_at }, (_, i) => (
                <span key={i} className={`h-px w-8 ${i < subs.length ? "bg-[var(--color-brass)]" : "bg-[var(--color-brass)]/20"}`} />
              ))}
            </div>
          </div>

          <div className="mt-12 grid gap-12 lg:grid-cols-[1fr_360px] lg:gap-16">
            <section aria-labelledby="upcoming">
              <h2 id="upcoming" className="display text-[28px]">Upcoming deliveries</h2>
              {!subs.length ? (
                <div className="mt-5 rounded-[var(--radius-panel)] border border-dashed border-[var(--color-hairline-strong)] p-8 text-center">
                  <p className="text-[17px] font-medium">No subscriptions yet</p>
                  <p className="mt-1 text-[14px] text-[var(--color-muted)]">Choose Subscribe &amp; Save on any product, or switch it on at checkout.</p>
                  <Link href="/shop" className="btn btn-primary mt-5">Browse the shop</Link>
                </div>
              ) : (
                dates.map((d) => {
                  const group = byDate.get(d)!;
                  return (
                    <div key={d} className="mt-6" data-delivery={d}>
                      <div className="flex items-baseline justify-between gap-4 border-b border-[var(--color-hairline)] pb-2">
                        <p className="flex items-center gap-2 font-medium">
                          <CalendarDays size={16} strokeWidth={1.5} className="text-[var(--color-brass)]" aria-hidden /> {longDate(d)}
                        </p>
                        <p className="tnum text-[14px] text-[var(--color-muted)]">
                          {group.reduce((n, s) => n + s.qty, 0)} item{group.reduce((n, s) => n + s.qty, 0) === 1 ? "" : "s"} ·{" "}
                          {money(group.reduce((n, s) => n + lineTotal(s), 0))}
                        </p>
                      </div>
                      <ul className="divide-y divide-[var(--color-hairline)]">
                        {group.map((s) => (
                          <Row key={s.id} s={s} pct={pct} total={lineTotal(s)} update={update} cancel={cancel} />
                        ))}
                      </ul>
                    </div>
                  );
                })
              )}
            </section>

            <aside aria-label="Summary" className="lg:sticky lg:top-[140px] lg:self-start">
              <div className="rounded-[var(--radius-panel)] border border-[var(--color-hairline)] bg-[var(--color-raised)] p-7">
                <p className="flex items-center gap-2 text-[14px] text-[var(--color-muted)]">
                  <CalendarDays size={16} strokeWidth={1.4} aria-hidden /> Next delivery
                </p>
                <p className="display mt-2 text-[32px] leading-tight" aria-live="polite">{dates[0] ? longDate(dates[0]) : "None scheduled"}</p>
                <p className="mt-3 text-[14px] text-[var(--color-muted)]">We&rsquo;ll text you two days before. Free delivery.*</p>
                <DeliveryNote className="mt-1.5" />
                <dl className="mt-6 space-y-2 border-t border-[var(--color-hairline)] pt-4 text-[14px]">
                  <div className="flex justify-between"><dt className="text-[var(--color-muted)]">Subscriptions</dt><dd className="tnum">{subs.length}</dd></div>
                  <div className="flex justify-between"><dt className="text-[var(--color-muted)]">Your rate</dt><dd className="tnum font-medium text-[var(--color-brass)]">{pct}% off</dd></div>
                </dl>
                <Link href="/shop" className="btn btn-primary mt-6 w-full">Add more items</Link>
              </div>
              <Link
                href={`/shop?ask=${encodeURIComponent("What should I add to my Subscribe & Save?")}`}
                className="mt-3 flex items-center gap-4 rounded-[var(--radius-panel)] border border-[var(--color-hairline)] p-5 transition-colors hover:border-[var(--color-brass)]/60"
              >
                <MessageCircle size={20} strokeWidth={1.4} className="text-[var(--color-brass)]" aria-hidden />
                <span className="flex-1">
                  <span className="block">Not sure what to add?</span>
                  <span className="block text-[14px] text-[var(--color-muted)]">{PERSONA.name} can suggest what you reorder most.</span>
                </span>
                <ArrowRight size={18} strokeWidth={1.4} className="text-[var(--color-muted)]" aria-hidden />
              </Link>
            </aside>
          </div>

          <AutoPay />
        </main>
      </SignedInOnly>
      <SiteFooter />
    </div>
  );
}

function Row({
  s, pct, total, update, cancel,
}: {
  s: Subscription; pct: number; total: number;
  update: (id: string, patch: Partial<Subscription>) => void; cancel: (id: string) => void;
}) {
  const p = byId(s.id);
  return (
    <li data-subscription={s.id} className="grid grid-cols-[80px_1fr] gap-4 py-5 sm:grid-cols-[96px_1fr_auto] sm:items-center">
      <Link href={`/shop/${p.id}`} className="aspect-square overflow-hidden rounded-none border border-[var(--color-hairline)] bg-[var(--color-plate)]">
        <ProductArt category={p.category} brand={p.brand} image={p.image} className="size-full" />
      </Link>
      <div className="min-w-0">
        <p className="text-[13px] text-[var(--color-muted)]">{p.brand}</p>
        <Link href={`/shop/${p.id}`} className="block text-[18px] leading-snug font-medium hover:underline">{p.name}</Link>
        <div className="mt-2.5 flex flex-wrap items-center gap-2 text-[13px]">
          <select
            value={s.weeks}
            onChange={(e) => update(s.id, { weeks: +e.target.value })}
            className="field h-8 w-auto px-2.5 text-[13px]"
            aria-label={`How often ${p.name} arrives`}
          >
            {SUBSCRIBE.weeks.map((w) => <option key={w} value={w}>{everyLabel(w)}</option>)}
          </select>
          <select
            value={s.qty}
            onChange={(e) => update(s.id, { qty: +e.target.value })}
            className="field h-8 w-auto px-2.5 text-[13px]"
            aria-label={`Quantity of ${p.name}`}
          >
            {Array.from({ length: 6 }, (_, i) => <option key={i + 1} value={i + 1}>Qty {i + 1}</option>)}
          </select>
          <button className="btn btn-sm btn-text h-8 px-2" onClick={() => update(s.id, { skipped: !s.skipped })}>
            {s.skipped ? <><Undo2 size={14} aria-hidden /> Undo skip</> : <><SkipForward size={14} aria-hidden /> Skip next</>}
          </button>
          <button className="btn btn-sm btn-text h-8 px-2 text-[var(--color-muted)]" onClick={() => cancel(s.id)}>
            <X size={14} aria-hidden /> Cancel
          </button>
        </div>
        {s.skipped && <p className="mt-1.5 text-[12px] text-[var(--color-muted)]">{longDate(s.next)} is skipped. You won&rsquo;t be charged for it.</p>}
      </div>
      <div className="col-start-2 text-left sm:col-start-3 sm:text-right">
        <p className="tnum text-[13px] text-[var(--color-muted)] line-through">{money(p.retail_price * s.qty)}</p>
        <p className="num text-[24px] leading-none text-[var(--color-brass)]">{money(total)}</p>
        <p className="mt-1 text-[12px] text-[var(--color-muted)]">member price, then {pct}% off</p>
      </div>
    </li>
  );
}

type Statement = {
  id: string;
  period: string;
  amount: number;
  status: "paid" | "due";
  paid_at?: number | string | null;
  due?: string | null;
  method?: string | null;
  items: { label: string; amount: number; note?: string }[];
};
type AutoPayInfo = {
  member: string;
  enrolled: boolean;
  autopay: boolean;
  account_label: string;
  bank: string;
  plan: { name: string; price: number; next_bill: string };
  statements: Statement[];
};

/** YYYY-MM-DD or epoch seconds, as e.g. "Jan 1, 2027" (a calendar date, so read it in UTC). */
function billDate(v?: number | string | null) {
  if (v == null || v === "") return "";
  const d = typeof v === "number" ? new Date(v * 1000) : new Date(`${v}T12:00:00Z`);
  return Number.isNaN(+d) ? String(v) : d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: typeof v === "number" ? "America/Phoenix" : "UTC" });
}

/** Auto-pay with eZePay (pay-by-bank) and the member's statements, each opening to its line items. */
function AutoPay() {
  const { memberId } = useSession();
  const [info, setInfo] = useState<AutoPayInfo | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const q = `/api/ezepay/autopay?member=${encodeURIComponent(memberId ?? "")}`;

  const load = useCallback(async () => {
    const r = await fetch(q, { cache: "no-store" }).catch(() => null);
    const d = await r?.json().catch(() => null);
    if (!r?.ok) return setError(d?.message || "Couldn't load your billing.");
    setError("");
    setInfo(d as AutoPayInfo);
  }, [q]);

  useEffect(() => {
    if (memberId) load();
  }, [memberId, load]);

  async function toggle() {
    if (!info) return;
    const next = !info.autopay;
    setSaving(true);
    setInfo({ ...info, autopay: next });
    const r = await fetch(q, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ autopay: next }) }).catch(() => null);
    const d = await r?.json().catch(() => null);
    setSaving(false);
    if (!r?.ok) {
      setInfo({ ...info, autopay: !next });
      return setError(d?.message || "Couldn't change auto-pay. Try again.");
    }
    setError("");
    if (d && typeof d.autopay === "boolean") setInfo(d as AutoPayInfo);
  }

  return (
    <section aria-labelledby="billing" className="mt-16 border-t border-[var(--color-hairline)] pt-12">
      <div className="grid gap-12 lg:grid-cols-[1fr_360px] lg:gap-16">
        <div className="min-w-0 lg:order-2">
          <h2 id="billing" className="display flex items-center gap-2 text-[28px]">
            <Landmark size={20} strokeWidth={1.5} className="text-[var(--color-brass)]" aria-hidden /> Auto-pay with eZePay
          </h2>
          {error && <p role="alert" className="mt-3 text-[14px] text-[var(--color-clay)]">{error}</p>}
          {!info ? (
            !error && <p className="mt-4 text-[14px] text-[var(--color-muted)]">Loading…</p>
          ) : (
            <div className="mt-5 rounded-[var(--radius-panel)] border border-[var(--color-hairline)] bg-[var(--color-raised)] p-6">
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <p className="font-medium">{info.autopay ? "Auto-pay is on" : "Auto-pay is off"}</p>
                  <p className="mt-1 text-[14px] text-[var(--color-muted)]">
                    {info.autopay ? "We pay each bill from your bank on its due date." : "You'll get a text to pay each bill."}
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={info.autopay}
                  aria-label="Auto-pay with eZePay"
                  disabled={saving || !info.enrolled}
                  onClick={toggle}
                  className={`relative h-7 w-12 shrink-0 rounded-full transition-colors disabled:opacity-60 ${info.autopay ? "bg-[var(--color-brass)]" : "bg-[var(--color-ink)]/20"}`}
                >
                  <span className={`absolute top-1 left-1 size-5 rounded-full bg-white shadow transition-transform ${info.autopay ? "translate-x-5" : ""}`} />
                </button>
              </div>
              <dl className="mt-6 space-y-2 border-t border-[var(--color-hairline)] pt-4 text-[14px]">
                <div className="flex justify-between gap-4"><dt className="text-[var(--color-muted)]">Pays from</dt><dd className="tnum text-right">{info.bank} {info.account_label}</dd></div>
                <div className="flex justify-between gap-4"><dt className="text-[var(--color-muted)]">Plan</dt><dd className="text-right">{info.plan.name}</dd></div>
                <div className="flex justify-between gap-4"><dt className="text-[var(--color-muted)]">Price</dt><dd className="tnum">{money(info.plan.price)} / month</dd></div>
                <div className="flex justify-between gap-4"><dt className="text-[var(--color-muted)]">Next bill</dt><dd className="tnum">{billDate(info.plan.next_bill)}</dd></div>
              </dl>
              <p className="mt-4 text-[12px] text-[var(--color-muted)]">Bank payments by eZePay · test mode</p>
            </div>
          )}
        </div>

        <div className="min-w-0 lg:order-1">
          <h2 className="display text-[28px]">Statements</h2>
          {info && info.statements.length === 0 && <p className="mt-4 text-[14px] text-[var(--color-muted)]">No statements yet.</p>}
          {info && info.statements.length > 0 && (
            <ul className="mt-4 border-t border-[var(--color-hairline)]">
              {info.statements.map((st) => {
                const isOpen = open === st.id;
                return (
                  <li key={st.id} className="border-b border-[var(--color-hairline)]">
                    <button
                      type="button"
                      className="flex w-full items-center gap-4 py-4 text-left"
                      aria-expanded={isOpen}
                      aria-controls={`st-${st.id}`}
                      onClick={() => setOpen(isOpen ? null : st.id)}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block font-medium">{st.period}</span>
                        <span className="block text-[13px] text-[var(--color-muted)]">
                          {st.status === "paid" ? `Paid${st.paid_at ? ` ${billDate(st.paid_at)}` : ""}${st.method ? ` · ${st.method}` : ""}` : `Due${st.due ? ` ${billDate(st.due)}` : ""}`}
                        </span>
                      </span>
                      <span
                        className={`rounded-full px-2.5 py-[3px] text-[12px] ${st.status === "paid" ? "bg-[var(--color-sage)]/10 text-[var(--color-sage)]" : "bg-[var(--color-copper)]/10 text-[var(--color-copper)]"}`}
                      >
                        {st.status === "paid" ? "Paid" : "Due"}
                      </span>
                      <span className="tnum w-20 text-right">{money(st.amount)}</span>
                      <ChevronDown size={16} className={`shrink-0 text-[var(--color-muted)] transition-transform ${isOpen ? "rotate-180" : ""}`} aria-hidden />
                    </button>
                    {isOpen && (
                      <dl id={`st-${st.id}`} className="mb-4 space-y-1.5 bg-[var(--color-plate)]/50 px-4 py-3 text-[14px]">
                        {st.items.map((it, i) => (
                          <div key={i} className="flex justify-between gap-4">
                            <dt className="text-[var(--color-muted)]">
                              {it.label}
                              {it.note && <span className="block text-[12px]">{it.note}</span>}
                            </dt>
                            <dd className="tnum">{money(it.amount)}</dd>
                          </div>
                        ))}
                        <div className="flex justify-between gap-4 border-t border-[var(--color-hairline)] pt-1.5 font-medium">
                          <dt>Total</dt>
                          <dd className="tnum">{money(st.amount)}</dd>
                        </div>
                      </dl>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}
