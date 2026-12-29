"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, ChevronLeft, Lock, MapPin, Plus, Repeat } from "lucide-react";
import { BANK_CONNECTED, BOX, DELIVERY_SLOTS, MEMBER_SAVE_PCT, PERSONA, SERVICE_FEE_PCT, SUBSCRIBE, byId, cardBrand, everyLabel, facts, limitProblem, money } from "@/lib/data";
import { canAdd, mostOf, stockOf, stockProblem } from "@/lib/stock";
import { orderTotals } from "@/lib/pricing";
import { isoIn, longDate, useSubscribeChoice, useSubscriptions } from "@/lib/subscriptions";
import { saveAddress } from "@/lib/account";
import { AddressSearch } from "@/components/shop/AddressSearch";
import { Monogram, ValAvatar, Wordmark } from "@/components/brand";
import { useSession, useMember } from "@/lib/session";
import { useShop } from "@/components/shop/ShopState";
import { MembershipFlow } from "@/components/membership/MembershipFlow";
import { useValPointer } from "@/components/ValPointer";
import { ProductArt } from "@/components/ProductArt";
import { LinePrice, RemoveButton, SavingsBreakdown, Stepper, totals } from "@/components/cart";
import { SiteFooter } from "@/components/SiteChrome";
import { ThemeSync } from "@/components/shop/ThemeToggle";

/** What Val was asked to do at checkout, handed over from the chat (see ValChat). */
type Autopilot = { day?: string | null; window?: string | null; address?: string | null; pay?: boolean };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const TIPS = [15, 18, 20] as const;

function Section({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="border-t border-[var(--color-hairline)] py-8 first:border-t-0 first:pt-0">
      <div className="mb-4 flex items-baseline justify-between">
        <h2 className="display text-[26px]">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/** The turn: membership is active and the member price lands on this order. */
function Welcome({ savings, onContinue }: { savings: number; onContinue: () => void }) {
  const me = useMember();
  const next = useRef(onContinue);
  next.current = onContinue;
  useEffect(() => {
    const t = setTimeout(() => next.current(), 3400);
    return () => clearTimeout(t);
  }, []);
  return (
    <div className="flex min-h-[480px] flex-col items-start justify-center">
      <div className="relative grid size-[112px] place-items-center">
        <span className="absolute inset-0 rounded-full border border-[var(--color-brass)] motion-safe:animate-[ring-out_1400ms_var(--ease-out)_300ms_both]" aria-hidden />
        <span className="grid size-[112px] place-items-center rounded-full bg-[var(--color-raised)] ring-1 ring-[var(--color-brass)]/50 motion-safe:animate-[seal-in_700ms_var(--ease-out)_both]">
          <Monogram size={72} />
        </span>
      </div>
      <h2 className="display mt-8 text-[40px] leading-[1.05] sm:text-[48px] motion-safe:animate-[fade-up_500ms_var(--ease-out)_250ms_both]">
        You&rsquo;re a member, {me.first}.
      </h2>
      <p className="mt-4 max-w-[46ch] text-[17px] text-[var(--color-ivory)]/85 motion-safe:animate-[fade-up_500ms_var(--ease-out)_400ms_both]">
        The Member Discount is now applied to this order
        {savings > 0 && (
          <>
            {" "}
            and you save <span className="num text-[var(--color-brass)]">{money(savings)}</span>
          </>
        )}
        . Next, choose where and when it arrives.
      </p>
      <button className="btn btn-lg btn-primary mt-9 motion-safe:animate-[fade-up_500ms_var(--ease-out)_550ms_both]" onClick={onContinue}>
        Continue to delivery
      </button>
    </div>
  );
}

/** Every item was removed: nothing to order until something is added. Or the cart couldn't be loaded, which isn't the same. */
function EmptyBag({ className = "" }: { className?: string }) {
  const { cartUnknown } = useShop();
  if (cartUnknown) return <p role="status" className={`text-[15px] text-[var(--color-muted)] ${className}`}>We can&rsquo;t load your cart right now. Trying again.</p>;
  return (
    <p role="status" className={`text-[15px] text-[var(--color-muted)] ${className}`}>
      Your cart is empty. <Link href="/shop" className="btn-text text-[var(--color-ivory)]">Back to the shop</Link>
    </p>
  );
}

/** Before joining: what this cart costs at retail, and what it costs as a member. */
function GateSummary({ joined = false }: { joined?: boolean }) {
  const { lines, cartUnknown, remove } = useShop();
  const { unreachable } = useSession();
  const t = totals(lines);
  const amount = (v: number) => (cartUnknown ? "–" : money(v)); // not $0.00 for a cart we haven't seen
  return (
    <aside className="lg:sticky lg:top-8 lg:self-start" aria-label="Order summary">
      <div className="rounded-[var(--radius-panel)] border border-[var(--color-hairline)] bg-[var(--color-raised)] p-6 sm:p-7">
        <h2 className="display text-[24px]">Your order</h2>
        {lines.length === 0 && <EmptyBag className="mt-5" />}
        <ul className="mt-5 space-y-3">
          {lines.map((l) => {
            const p = byId(l.id);
            return (
              <li key={l.id} className="grid grid-cols-[48px_1fr_auto] items-center gap-3">
                <span className="size-12 overflow-hidden rounded-none ring-1 ring-[var(--color-hairline)]">
                  <ProductArt category={p.category} brand={p.brand} image={p.image} className="size-full" />
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-[14px] font-medium">{p.name}</span>
                  <span className="flex items-center gap-3 text-[12px] text-[var(--color-muted)]">
                    Qty {l.qty}
                    <RemoveButton name={p.name} onClick={() => remove(l.id)} />
                  </span>
                </span>
                <span className="tnum text-[14px]">{money(p.retail_price * l.qty)}</span>
              </li>
            );
          })}
        </ul>
        <dl className="mt-6 space-y-2.5 border-t border-[var(--color-hairline)] pt-5 text-[15px]">
          <div className="flex justify-between">
            <dt className="text-[var(--color-muted)]">Retail price</dt>
            <dd className="tnum text-[var(--color-muted)] line-through">{amount(t.retail)}</dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-[var(--color-muted)]">Delivery</dt>
            <dd>Free</dd>
          </div>
          <div className="flex items-baseline justify-between border-t border-[var(--color-hairline)] pt-4">
            <dt className="flex items-center gap-2 font-medium">
              <span className="inline-flex h-[18px] items-center rounded-[4px] bg-[var(--color-brass)] px-1.5 text-[10px] font-medium tracking-[0.08em] text-[var(--color-on-brass)] uppercase">Val</span>
              Val Price
              {joined && <Check size={15} strokeWidth={2.5} className="text-[var(--color-brass)]" aria-label="applied" />}
            </dt>
            <dd className="num text-[30px] leading-none">{amount(t.member)}</dd>
          </div>
        </dl>
        {!cartUnknown && <SavingsBreakdown lines={lines} pitch={!joined} className="mt-5" />}
        {/* they may well be a member already */}
        {!unreachable && <p className="mt-6 rounded-none bg-[var(--color-canvas)] p-3.5 text-[13px] leading-relaxed text-[var(--color-muted)]">
          {joined ? "Next, choose where and when it arrives. Tax, a service fee and your tip are added there." : "Finish joining to choose a delivery window and place the order. Tax, a service fee and your tip are added on the next step."}
        </p>}
      </div>
    </aside>
  );
}

export default function Checkout() {
  const router = useRouter();
  const { lines, cartUnknown, setQty: setLineQty, remove } = useShop();
  const session = useSession();
  // gate: not a member yet, so joining comes first · welcome: the membership turn · order: delivery and payment
  const [phase, setPhase] = useState<"loading" | "gate" | "welcome" | "order">("loading");
  const plan = useRef<Autopilot | null>(null);
  const [valNote, setValNote] = useState<string | null>(null);
  // A member arriving from Val gets her cursor; a shopper who just joined does not.
  const runAutopilot = useRef(true);
  const [day, setDay] = useState<keyof typeof DELIVERY_SLOTS>("Today");
  const [slot, setSlot] = useState(DELIVERY_SLOTS.Today[0] ?? "");
  const [tip, setTip] = useState<number | "custom">(18);
  const [custom, setCustom] = useState("10");
  // Subscribe & Save: repeat these items on a schedule; ?subscribe=<weeks> comes from a product page.
  const [subWeeks, setSubWeeks] = useSubscribeChoice();
  const subs = useSubscriptions();
  useEffect(() => {
    const w = Number(new URLSearchParams(window.location.search).get("subscribe"));
    if (SUBSCRIBE.weeks.includes(w)) setSubWeeks(w);
  }, [setSubWeeks]);
  const [placing, setPlacing] = useState(false);
  // A promo code and the percentage it takes off. The server checks it now, and again when the order is placed.
  const [codeText, setCodeText] = useState("");
  const [promo, setPromo] = useState<{ code: string; pct: number } | null>(null);
  const free = promo?.pct === 100;
  const payable = free || (BANK_CONNECTED && !!promo); // what can be placed on this page
  const [codeError, setCodeError] = useState<string | null>(null);
  const [codeBusy, setCodeBusy] = useState(false);
  const applyCode = async () => {
    if (!codeText.trim() || codeBusy) return;
    setCodeBusy(true);
    setCodeError(null);
    const r = await fetch("/api/promo", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: codeText }) }).catch(() => null);
    const d = (await r?.json().catch(() => null)) as { code?: string; pct?: number; message?: string } | null;
    setCodeBusy(false);
    if (r?.ok && d?.code) {
      setPromo({ code: d.code, pct: d.pct ?? 100 });
      setCodeText("");
    } else setCodeError((r?.status === 404 && d?.message) || "Couldn\u2019t check the code. Please try again.");
  };
  const [payError, setPayError] = useState<string | null>(null);
  // This checkout's own mark, sent with the order: if it has to be sent again, it's still placed only once.
  const orderKey = useRef<string | null>(null);
  // Their saved addresses, the last one used first. A new one typed in here is saved to their account.
  const choices = session.profile.addresses;
  const [picked, setPicked] = useState<string | null>(null);
  const chosen = choices.find((a) => a.id === picked) ?? choices[0];
  const [finding, setFinding] = useState(false);
  const [addressError, setAddressError] = useState("");
  const adding = finding || !choices.length;
  const [val, setVal] = useState<string | null>(null); // banner while Val is checking out
  const stopped = useRef(false);
  const pointer = useValPointer(() => ({ x: window.innerWidth - 160, y: window.innerHeight * 0.35 }));

  // Read Val's hand-off once, then decide whether this shopper has to join first.
  useEffect(() => {
    if (!session.ready || phase !== "loading") return;
    try {
      // (keep what an earlier run already read: dev mode runs effects twice)
      const saved = JSON.parse(sessionStorage.getItem("club-autopilot") ?? "null");
      if (saved) plan.current = saved;
      sessionStorage.removeItem("club-autopilot");
    } catch {}
    if (session.member) {
      setPhase("order");
    } else {
      // Val can bring a guest here, but only members can be checked out by her.
      if (plan.current) setValNote(`Join Val to check out. Once you're a member, I can place orders for you.`);
      setPhase("gate");
    }
  }, [session.ready, session.member, phase]);

  /** The saved address Val was told ("home"), by its label. */
  const savedAddress = (name?: string | null) => (name ? choices.find((a) => a.label.toLowerCase() === name.trim().toLowerCase() || a.id === name) : undefined);

  // Delivery choices Val was given carry over after joining (she doesn't pay for a new member).
  const applyChoices = (p: Autopilot) => {
    const saved = savedAddress(p.address);
    if (saved) setPicked(saved.id);
    const d = (p.day && p.day in DELIVERY_SLOTS ? p.day : null) as keyof typeof DELIVERY_SLOTS | null;
    if (d) setDay(d);
    if (p.window && DELIVERY_SLOTS[d ?? day].includes(p.window)) setSlot(p.window);
  };

  // Val checks out for a member: each step is a real click by her cursor, so the member can watch and stop it.
  useEffect(() => {
    if (phase !== "order" || !plan.current) return;
    const auto = plan.current;
    plan.current = null;
    if (!session.member || !runAutopilot.current) {
      applyChoices(auto);
      return;
    }
    const go = async () => {
      const p = pointer.api;
      const q = (key: string) => document.querySelector(`[data-val="${CSS.escape(key)}"]`);
      const step = async (key: string, caption: string) => {
        if (stopped.current) throw new Error("stopped");
        await p.moveTo(q(key), caption);
        if (stopped.current) throw new Error("stopped");
        await p.click(q(key));
        await sleep(350);
      };
      setVal("Val is checking out for you");
      await sleep(900);
      try {
        const to = savedAddress(auto.address);
        if (to) await step(`address-${to.id}`, `Delivering to ${to.label}`);
        // skip a day tab that is already selected (clicking it would reset the time slot)
        if (auto.day && q(`day-${auto.day}`)?.getAttribute("aria-selected") !== "true") await step(`day-${auto.day}`, `Delivery ${auto.day.toLowerCase()}`);
        if (auto.window) {
          await sleep(200); // the slots re-render after a day change
          await step(`slot-${auto.window}`, `Picking ${auto.window}`);
        }
        if (auto.pay) {
          // she can't pay: no bank is connected, and a promo code is the member's to enter
          await p.moveTo(q("payment"), "Enter your promo code here to place the order");
          setVal(null);
          await sleep(2600);
          p.hide();
        } else {
          p.say("Ready when you are");
          setVal(null);
          await sleep(1600);
          p.hide();
        }
      } catch {
        p.hide();
        setVal(null);
      }
    };
    go();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  const t = totals(lines);
  const o = orderTotals(lines, {
    subscribed: subWeeks !== null,
    tip: tip === "custom" ? { amount: Math.max(0, Number(custom) || 0) } : { pct: tip },
    off: promo?.pct,
  });
  const amount = (v: number) => (cartUnknown ? "–" : money(v)); // not $0.00 for a cart we haven't seen
  // Out of stock, or not confirmed: it stays in the bag, and the order waits until it's removed.
  const gone = lines.map((l) => byId(l.id)).filter((p) => !canAdd(p)).map((p) => p.name);
  // More than the store has left: the order waits until it's fewer.
  const short = lines.map((l) => ({ p: byId(l.id), qty: l.qty })).filter(({ p, qty }) => canAdd(p) && qty > mostOf(p)).map(({ p }) => `${mostOf(p)} of ${p.name}`);
  const limit = lines.length ? limitProblem(lines, o.items) : null;

  const placeOrder = async () => {
    if (!chosen) return;
    setPayError(null);
    setPlacing(true);
    orderKey.current ??= crypto.randomUUID();
    const body = JSON.stringify({
      key: orderKey.current,
      day,
      slot,
      address_label: chosen.label,
      address_line: chosen.line,
      lines: lines.map((l) => ({ id: l.id, qty: l.qty })),
      tip: o.tip,
      subscribed: subWeeks !== null,
      promo: promo?.code ?? "",
      shown: o.total,
    });
    // No answer doesn't mean no order: it may have been placed and the reply lost. Ask again with the same key,
    // which gives back that order instead of placing another.
    let saved: Response | null = null;
    for (const wait of [0, 1000, 2000]) {
      await sleep(wait);
      saved = await fetch("/api/orders", { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true }).catch(() => null);
      if (saved && saved.status < 500) break;
    }
    const d = (await saved?.json().catch(() => null)) as { id?: string; message?: string } | null;
    if (!saved?.ok || !d?.id) {
      setPlacing(false);
      if (saved?.status === 401) session.recheck();
      // 409: refused (the code, a limit, the hours, the day is full), and the server says why
      const why = saved?.status === 409 || saved?.status === 401 ? d?.message : null;
      setPayError(
        why
          ? `${why} Your order wasn’t placed, and nothing was charged. Your cart is still here.`
          : saved && saved.status < 500
            ? "Your order wasn’t placed, and nothing was charged. Your cart is still here. Please try again."
            : "We couldn’t confirm that your order went through. Look in your account, or try again: it won’t be placed twice.",
      );
      // refused outright, so the next try is a new order; without an answer, it may be the same one
      if (saved && saved.status < 500) orderKey.current = null;
      return;
    }
    if (subWeeks) subs.add(lines.map((l) => ({ id: l.id, qty: l.qty })), subWeeks, isoIn(subWeeks * 7));
    setSubWeeks(null); // the next cart starts without it
    router.push(`/orders/${d.id}`);
  };

  return (
    <div className="min-h-dvh">
      <ThemeSync />
      {pointer.node}
      {val && (
        <div role="status" className="fixed bottom-5 left-1/2 z-[96] flex -translate-x-1/2 animate-[fade-up_260ms_var(--ease-out)_both] items-center gap-3 border border-[var(--color-hairline-strong)] bg-[var(--color-raised)] py-2 pr-4 pl-2 shadow-[var(--shadow-float)]">
          <ValAvatar size={30} status />
          <span className="text-[14px]">{val}</span>
          <button
            className="btn btn-sm btn-outline h-8 px-3 text-[13px]"
            onClick={() => {
              stopped.current = true;
              setVal(null);
            }}
          >
            Stop
          </button>
        </div>
      )}
      <header className="bar border-b border-[var(--color-hairline)]">
        <div className="container-club flex h-[76px] items-center justify-between gap-4">
          <Wordmark />
          <ol className="hidden items-center gap-2 text-[13px] md:flex" aria-label="Checkout steps">
            {[
              { k: "Membership", done: session.member, on: phase === "gate" || phase === "welcome" },
              { k: "Delivery", done: false, on: phase === "order" },
              { k: "Payment", done: false, on: false },
            ].map((x, i) => (
              <li key={x.k} className="flex items-center gap-2">
                {i > 0 && <span className="h-px w-8 bg-[var(--color-hairline-strong)]" aria-hidden />}
                <span
                  className={`grid size-6 place-items-center rounded-full text-[11px] font-medium ${
                    x.done ? "bg-[var(--color-brass)] text-[var(--color-on-brass)]" : x.on ? "ring-1 ring-[var(--color-brass)] text-[var(--color-brass)]" : "ring-1 ring-[var(--color-hairline-strong)] text-[var(--color-muted)]"
                  }`}
                >
                  {x.done ? <Check size={13} strokeWidth={3} aria-hidden /> : i + 1}
                </span>
                <span className={x.on || x.done ? "text-[var(--color-ivory)]" : "text-[var(--color-muted)]"}>{x.k}</span>
              </li>
            ))}
          </ol>
          <p className="flex items-center gap-2 text-[13px] text-[var(--color-muted)]">
            <Lock size={14} aria-hidden />
            <span>Secure checkout</span>
          </p>
        </div>
      </header>

      <main className="container-club pt-10 pb-24">
        <Link href="/shop" className="inline-flex items-center gap-1 text-[14px] text-[var(--color-muted)] hover:text-[var(--color-ivory)]">
          <ChevronLeft size={16} aria-hidden /> Back to the shop
        </Link>
        <h1 className="display mt-4 text-[40px] sm:text-[48px]">
          {phase === "gate" ? "Join Val to check out" : phase === "welcome" ? "Membership active" : "Review your order"}
        </h1>
        {phase === "gate" && (
          <p className="mt-3 max-w-[60ch] text-[var(--color-muted)]">
            Checkout is for members. Join in a few steps, and the Member Discount applies to this order straight away.
          </p>
        )}

        <div className="mt-10 grid gap-10 lg:grid-cols-[1fr_400px] lg:gap-16">
          <div className="min-w-0">
            {phase === "gate" && (
              <>
                {valNote && (
                  <div className="mb-8 flex items-start gap-3 rounded-none bg-[var(--color-raised)] p-4 ring-1 ring-[var(--color-hairline)]">
                    <ValAvatar size={36} status />
                    <p className="text-[14px] leading-relaxed">
                      <span className="font-medium">{PERSONA.name}</span>
                      <span className="text-[var(--color-muted)]"> · </span>
                      {valNote}
                    </p>
                  </div>
                )}
                <div className="flex min-h-[560px] flex-col">
                  <MembershipFlow
                    compact
                    signInHref="/signin?next=/checkout"
                    onDone={() => {
                      runAutopilot.current = false;
                      setValNote(null);
                      setPhase("welcome");
                      window.scrollTo({ top: 0, behavior: "smooth" });
                    }}
                  />
                </div>
              </>
            )}

            {phase === "welcome" && <Welcome savings={t.savings} onContinue={() => setPhase("order")} />}

            {phase === "order" && (
              <div className="animate-[fade-up_420ms_var(--ease-out)_both]">
            <Section title="Deliver to">
              <fieldset className="grid gap-2 sm:grid-cols-2">
                <legend className="sr-only">Delivery address</legend>
                {choices.map((a) => (
                  <label key={a.id} className="cursor-pointer">
                    <input type="radio" name="address" className="peer sr-only" checked={chosen?.id === a.id} onChange={() => { setPicked(a.id); setFinding(false); }} />
                    <span
                      data-val={`address-${a.id}`}
                      className="flex h-full gap-3 rounded-none border border-[var(--color-hairline-strong)] p-4 transition-colors peer-checked:border-[var(--color-brass)] peer-checked:bg-[var(--color-brass)]/10 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--color-brass)] hover:border-[var(--color-ivory)]/40"
                    >
                      <MapPin size={18} strokeWidth={1.4} className="mt-0.5 shrink-0 text-[var(--color-muted)]" aria-hidden />
                      <span>
                        <span className="flex items-baseline gap-2">
                          <span className="font-medium">{a.label}</span>
                        </span>
                        <span className="mt-0.5 block text-[14px] text-[var(--color-muted)]">{a.line}</span>
                      </span>
                    </span>
                  </label>
                ))}
                {choices.length > 0 && <button
                  type="button"
                  aria-expanded={finding}
                  onClick={() => setFinding((f) => !f)}
                  className="flex h-full items-center gap-3 rounded-none border border-dashed border-[var(--color-hairline-strong)] p-4 text-left transition-colors hover:border-[var(--color-ivory)]/40"
                >
                  <Plus size={18} strokeWidth={1.4} className="shrink-0 text-[var(--color-muted)]" aria-hidden />
                  <span>
                    <span className="block font-medium">Another address</span>
                    <span className="mt-0.5 block text-[14px] text-[var(--color-muted)]">Deliver anywhere we can reach</span>
                  </span>
                </button>}
              </fieldset>
              {adding && (
                <div className="mt-4">
                  <AddressSearch
                    autoFocus={finding}
                    label="Deliver to this address"
                    onCancel={() => setFinding(false)}
                    onPick={async (found) => {
                      const r = await saveAddress(found);
                      setAddressError(r.ok ? "" : r.message);
                      if (!r.ok || !r.addresses) return;
                      session.signedInAs({ ...session.profile, addresses: r.addresses });
                      setPicked(r.addresses[0].id);
                      setFinding(false);
                    }}
                  />
                  {addressError && <p role="alert" className="mt-2 text-[14px] text-[var(--color-clay)]">{addressError}</p>}
                </div>
              )}
            </Section>

            <Section title="Delivery window">
              <div role="tablist" aria-label="Delivery day" className="mb-4 inline-flex rounded-none border border-[var(--color-hairline-strong)] p-1">
                {(Object.keys(DELIVERY_SLOTS) as (keyof typeof DELIVERY_SLOTS)[]).map((d) => (
                  <button
                    key={d}
                    data-val={`day-${d}`}
                    role="tab"
                    aria-selected={day === d}
                    onClick={() => {
                      setDay(d);
                      setSlot(DELIVERY_SLOTS[d][0]);
                    }}
                    className={`h-9 rounded-none px-4 text-[14px] transition-colors ${day === d ? "bg-[var(--color-raised-2)] text-[var(--color-ivory)]" : "text-[var(--color-muted)] hover:text-[var(--color-ivory)]"}`}
                  >
                    {d}
                  </button>
                ))}
              </div>
              <fieldset>
                <legend className="sr-only">Time slot, {day}</legend>
                <div className="grid gap-2 sm:grid-cols-3">
                  {DELIVERY_SLOTS[day].map((s) => (
                    <label key={s} className="cursor-pointer">
                      <input type="radio" name="slot" className="peer sr-only" checked={slot === s} onChange={() => setSlot(s)} />
                      <span data-val={`slot-${s}`} className="tnum flex h-12 items-center justify-center rounded-none border border-[var(--color-hairline-strong)] text-[14px] transition-colors peer-checked:border-[var(--color-brass)] peer-checked:bg-[var(--color-brass)]/10 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--color-brass)] hover:border-[var(--color-ivory)]/40">
                        {s}
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
            </Section>

            <Section title="Payment">
              <div data-val="payment">
                {promo ? (
                  <div className="flex items-center justify-between gap-4 border border-[var(--color-hairline-strong)] p-4" role="status">
                    <p>
                      <span className="font-medium">{promo.code}</span> applied. <span className="text-[var(--color-muted)]">{free ? "This order is free, so there’s nothing to pay." : `${promo.pct}% off.${BANK_CONNECTED ? "" : " Bank payment isn’t available yet, so the rest can’t be paid."}`}</span>
                    </p>
                    <button type="button" className="btn-text text-[14px]" onClick={() => setPromo(null)}>Remove code</button>
                  </div>
                ) : (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void applyCode();
                    }}
                  >
                    <p className="max-w-[60ch] text-[14px] text-[var(--color-muted)]">Bank payment isn&rsquo;t available yet. To place this order, enter a promo code.</p>
                    <label htmlFor="promo" className="field-label mt-4 block">Promo code</label>
                    <div className="flex max-w-[420px] gap-2">
                      <input
                        id="promo"
                        value={codeText}
                        onChange={(e) => { setCodeText(e.target.value.toUpperCase()); setCodeError(null); }}
                        autoComplete="off"
                        autoCapitalize="characters"
                        spellCheck={false}
                        aria-invalid={!!codeError}
                        aria-describedby={codeError ? "promo-error" : undefined}
                        className="field uppercase"
                      />
                      <button className="btn btn-outline shrink-0" disabled={codeBusy || !codeText.trim()}>Apply</button>
                    </div>
                    {codeError && <p id="promo-error" role="alert" className="mt-2 text-[14px] text-[var(--color-clay)]">{codeError}</p>}
                  </form>
                )}
              </div>
            </Section>

            <Section title={cartUnknown ? "Items" : `Items (${t.count})`} action={<Link href="/shop" className="btn-text text-[14px]">Keep shopping</Link>}>
              {lines.length === 0 && <EmptyBag />}
              <ul className="divide-y divide-[var(--color-hairline)]">
                {lines.map((l) => {
                  const p = byId(l.id);
                  return (
                    <li key={l.id} className="grid grid-cols-[72px_1fr] gap-4 py-4 first:pt-0 sm:grid-cols-[72px_1fr_auto] sm:items-center">
                      <div className="size-[72px] overflow-hidden rounded-none border border-[var(--color-hairline)]">
                        <ProductArt category={p.category} brand={p.brand} image={p.image} className="size-full" />
                      </div>
                      <div>
                        <p className="font-medium">{p.name}</p>
                        <p className="text-[13px] text-[var(--color-muted)]">{facts(cardBrand(p), p.format)}</p>
                        {stockProblem(p, l.qty) && <p className="mt-0.5 text-[12px] text-[var(--color-clay)]" data-stock={stockOf(p)}>{stockProblem(p, l.qty)}</p>}
                        <div className="mt-2 flex items-center gap-4">
                          <Stepper qty={l.qty} label={p.name} onChange={(q) => setLineQty(l.id, q)} noMore={!canAdd(p) || l.qty >= mostOf(p)} />
                          <RemoveButton name={p.name} onClick={() => remove(l.id)} />
                        </div>
                      </div>
                      <div className="col-start-2 flex sm:col-start-3 max-sm:[&>div]:items-start">
                        <LinePrice p={p} qty={l.qty} size={22} />
                      </div>
                    </li>
                  );
                })}
              </ul>
            </Section>
              </div>
            )}
          </div>

          {/* Summary */}
          {phase !== "order" ? (
            <GateSummary joined={phase === "welcome"} />
          ) : (
          <aside className="lg:sticky lg:top-8 lg:self-start" aria-label="Order summary">
            <div className="rounded-[var(--radius-panel)] border border-[var(--color-hairline)] bg-[var(--color-raised)] p-6 sm:p-7">
              <h2 className="display text-[26px]">Summary</h2>
              {/* every line here adds up to the total (lib/pricing.ts) */}
              <dl className="mt-5 space-y-3 text-[15px]" data-totals>
                {/* each item at retail, then what each discount takes off, down to the items' price */}
                {!cartUnknown && lines.map((l) => {
                  const p = byId(l.id);
                  return (
                    <div key={l.id} className="flex justify-between gap-4" data-breakdown="item">
                      <dt className="min-w-0">{p.name}{l.qty > 1 && <span className="whitespace-nowrap text-[var(--color-muted)]"> {l.qty} × {money(p.retail_price)}</span>}</dt>
                      <dd className="tnum">{money(p.retail_price * l.qty)}</dd>
                    </div>
                  );
                })}
                {!cartUnknown && ([
                  [`Member Discount (${MEMBER_SAVE_PCT}% off)`, o.retail - o.base - o.bundle],
                  ["Bundle price", o.bundle],
                  [`Box Discount (${BOX.pct}% off)`, o.box],
                  [`Subscribe & Save (${SUBSCRIBE.pct}% off)`, o.subscribe],
                ] as const).map(([k, v]) => v >= 0.005 && (
                  <div key={k} className="flex justify-between gap-4" data-breakdown="discount">
                    <dt className="text-[var(--color-muted)]">{k}</dt>
                    <dd className="tnum text-[var(--color-brass)]">−{money(v)}</dd>
                  </div>
                ))}
                <div className={`flex justify-between gap-4 ${cartUnknown ? "" : "border-t border-[var(--color-hairline)] pt-3"}`} data-line="items">
                  <dt className="text-[var(--color-muted)]">Items{cartUnknown ? "" : ` (${o.count})`}, after discounts</dt>
                  <dd className="tnum">{amount(o.items)}</dd>
                </div>
                {promo && (
                  <div className="flex justify-between gap-4" data-line="promo">
                    <dt className="text-[var(--color-muted)]">Code {promo.code}{free ? "" : ` (${promo.pct}% off)`}</dt>
                    <dd className="tnum">{cartUnknown ? "–" : `−${money(o.promo)}`}</dd>
                  </div>
                )}
                <div className="flex justify-between gap-4">
                  <dt className="text-[var(--color-muted)]">Delivery</dt>
                  <dd className="tnum">Free</dd>
                </div>
                <div className="flex justify-between gap-4" data-line="fee">
                  <dt className="text-[var(--color-muted)]">Service fee ({SERVICE_FEE_PCT}%)</dt>
                  <dd className="tnum">{amount(o.fee)}</dd>
                </div>
                <div className="flex justify-between gap-4" data-line="tip">
                  <dt className="text-[var(--color-muted)]">Driver tip</dt>
                  <dd className="tnum">{amount(o.tip)}</dd>
                </div>
              </dl>
              {!free && (
              <fieldset>
                <legend className="sr-only">Driver tip, as a share of the discounted items</legend>
                <div className="mt-3 grid grid-cols-4 gap-2">
                  {[...TIPS, "custom" as const].map((v) => (
                    <label key={v} className="cursor-pointer">
                      <input type="radio" name="tip" className="peer sr-only" checked={tip === v} onChange={() => setTip(v)} />
                      <span className="tnum flex h-11 items-center justify-center rounded-none border border-[var(--color-hairline-strong)] text-[14px] transition-colors peer-checked:border-[var(--color-brass)] peer-checked:bg-[var(--color-brass)]/12 peer-checked:text-[var(--color-ivory)] peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--color-brass)] text-[var(--color-muted)] hover:border-[var(--color-ivory)]/40">
                        {v === "custom" ? "Custom" : `${v}%`}
                      </span>
                    </label>
                  ))}
                </div>
                {tip === "custom" && (
                  <div className="relative mt-3">
                    <label htmlFor="tip-custom" className="sr-only">Custom tip in dollars</label>
                    <span className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-[var(--color-muted)]">$</span>
                    <input id="tip-custom" inputMode="decimal" value={custom} onChange={(e) => setCustom(e.target.value)} className="field tnum pl-8" />
                  </div>
                )}
              </fieldset>
              )}
              <dl className="mt-3 space-y-3 text-[15px]">
                <div className="flex justify-between gap-4" data-line="tax">
                  <dt className="text-[var(--color-muted)]">Tax</dt>
                  <dd className="tnum">{amount(o.tax)}</dd>
                </div>
                <div className="flex items-baseline justify-between border-t border-[var(--color-hairline)] pt-4" data-line="total">
                  <dt className="text-[17px] font-medium">Total</dt>
                  <dd className="num text-[36px] leading-none">{amount(o.total)}</dd>
                </div>
              </dl>

              {!cartUnknown && <SavingsBreakdown lines={lines} className="mt-6" subscribe={o.subscribe ? { pct: SUBSCRIBE.pct, amount: o.subscribe } : undefined} />}

              <section className="mt-6 border-t border-[var(--color-hairline)] pt-5" data-subscribe-save>
                <label className="flex cursor-pointer items-start justify-between gap-4">
                  <span className="flex gap-3">
                    <Repeat size={18} strokeWidth={1.4} className="mt-1 shrink-0 text-[var(--color-brass)]" aria-hidden />
                    <span>
                      <span className="display block text-[20px] leading-tight">
                        Subscribe &amp; Save <span className="text-[var(--color-brass)]">{SUBSCRIBE.pct}%</span>
                      </span>
                      <span className="mt-1 block text-[14px] text-[var(--color-muted)]">
                        Get these items on repeat and save {SUBSCRIBE.pct}% today and on every delivery. Skip or cancel anytime.
                      </span>
                    </span>
                  </span>
                  <input
                    type="checkbox"
                    role="switch"
                    className="peer sr-only"
                    checked={subWeeks !== null}
                    onChange={(e) => setSubWeeks(e.target.checked ? SUBSCRIBE.default_weeks : null)}
                  />
                  <span
                    className="relative mt-1 h-7 w-12 shrink-0 rounded-full border border-[var(--color-hairline-strong)] transition-colors peer-checked:border-[var(--color-brass)] peer-checked:bg-[var(--color-brass)] peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--color-brass)] after:absolute after:top-[3px] after:left-[3px] after:size-5 after:rounded-full after:bg-[var(--color-muted)] after:transition-all after:duration-200 peer-checked:after:left-[23px] peer-checked:after:bg-[var(--color-canvas)]"
                    aria-hidden
                  />
                </label>
                {subWeeks !== null && (
                  <div className="mt-4 animate-[fade-up_240ms_var(--ease-out)_both]">
                    <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Delivery frequency">
                      {SUBSCRIBE.weeks.map((w) => (
                        <button
                          key={w}
                          role="radio"
                          aria-checked={subWeeks === w}
                          onClick={() => setSubWeeks(w)}
                          className={`h-9 border px-3.5 text-[13px] transition-colors ${subWeeks === w ? "border-[var(--color-brass)] bg-[var(--color-brass)]/12 text-[var(--color-ivory)]" : "border-[var(--color-hairline-strong)] text-[var(--color-muted)] hover:border-[var(--color-ivory)]/40"}`}
                        >
                          {everyLabel(w)}
                        </button>
                      ))}
                    </div>
                    <p className="mt-3 text-[14px] text-[var(--color-ivory)]/85">
                      Today&rsquo;s order is the first delivery. Next: <span className="tnum">{longDate(isoIn(subWeeks * 7))}</span>. You&rsquo;ll get a text two days before.
                    </p>
                  </div>
                )}
              </section>

              {payError && (
                <p role="alert" className="mt-3 border border-[var(--color-clay)]/35 bg-[var(--color-clay)]/[0.06] px-4 py-3 text-[14px] leading-snug text-[var(--color-clay)]">
                  {payError}
                </p>
              )}
              {gone.length > 0 && (
                <p role="status" data-out className="mt-3 border border-[var(--color-clay)]/35 bg-[var(--color-clay)]/[0.06] px-4 py-3 text-[14px] leading-snug text-[var(--color-clay)]">
                  {new Intl.ListFormat("en-US").format(gone)} {gone.length > 1 ? "are" : "is"} out of stock. Remove {gone.length > 1 ? "them" : "it"} from your cart to order.
                </p>
              )}
              {short.length > 0 && (
                <p role="status" data-short className="mt-3 border border-[var(--color-clay)]/35 bg-[var(--color-clay)]/[0.06] px-4 py-3 text-[14px] leading-snug text-[var(--color-clay)]">
                  Only {new Intl.ListFormat("en-US").format(short)} left. Lower the quantity to order.
                </p>
              )}
              {limit && (
                <p role="status" data-limit className="mt-3 border border-[var(--color-clay)]/35 bg-[var(--color-clay)]/[0.06] px-4 py-3 text-[14px] leading-snug text-[var(--color-clay)]">
                  {limit} Remove something from your cart to order.
                </p>
              )}
              <p className="mt-4 text-center text-[13px] text-[var(--color-muted)]">{!chosen ? "Add a delivery address to place this order." : payable || !lines.length ? "Your driver will check your ID at the door." : "Enter a promo code under Payment to place this order."}</p>
              <button
                data-val="place-order"
                className="btn btn-lg btn-primary mt-4 w-full"
                disabled={placing || lines.length === 0 || !payable || !!limit || gone.length > 0 || short.length > 0 || !chosen}
                onClick={() => void placeOrder()}
              >
                {placing ? (
                  <>
                    <span className="size-4 animate-spin rounded-full border-2 border-[var(--color-ink)]/30 border-t-[var(--color-ink)]" aria-hidden />
                    Placing your order…
                  </>
                ) : (
                  "Place order"
                )}
              </button>
            </div>
          </aside>
          )}
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
