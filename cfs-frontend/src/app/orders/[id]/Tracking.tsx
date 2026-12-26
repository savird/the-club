"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { BadgeCheck, Bell, Check, ChevronRight, ExternalLink, FileCheck2, IdCard, Landmark, Package, Pencil, Store } from "lucide-react";
import { ADDRESSES, money } from "@/lib/data";
import { SiteFooter } from "@/components/SiteChrome";
import { ShopHeader } from "@/components/shop/ShopHeader";
import { ThemeSync } from "@/components/shop/ThemeToggle";
import { DeliveryMap, type MapStop } from "@/components/DeliveryMap";
import { buildTrip, loadOrder, snapshotFromLive, type FiledTrip, type Trip } from "@/lib/trip";
import { RateDriver, type Rating } from "./RateDriver";

/*
 * Order tracking, live. The Val team works the order in the admin (packed, driver assigned, out,
 * delivered) or the driver does in the driver app or Onfleet; this page polls every two seconds:
 *   confirmed (then packed) -> driver assigned -> out for delivery (then at the door) -> delivered
 * Every step, time, driver and vehicle comes from the order itself, never from a timer or a made-up
 * driver; an order Val doesn't have says so. It shows this member's own delivery only: nothing about
 * the driver's other stops, not even through the ETA (see `eta`).
 */

type Status = "confirmed" | "packed" | "out" | "delivered" | "canceled";
type Driver = { id?: string; name: string; vehicle?: string; plate?: string };
type LiveOrder = {
  id: string;
  status: Status;
  driver: Driver | null;
  driver_at?: number | null;
  arrived_at?: number | null; // the driver tapped "Arrived" in the driver app
  placed_at?: number;
  history?: { status: Status; at: number }[];
  items?: number;
  day?: string;
  slot?: string;
  address_label?: string;
  address_line?: string;
  tracking?: string | null;
  steps?: Record<string, number>; // what the driver did, and when
  eta?: number | null; // estimated minutes for the drive; null when it isn't known (the window shows instead)
  promo?: string | null; // the code that made it free: no payment, and nothing to pay
  rating?: Rating | null; // the member's rating of the driver, once given
  trip_report?: FiledTrip | null; // filed when the driver finishes the delivery
  payment?: { status: "awaiting" | "authorized" | "settled" | "returned"; id?: string | null; account?: string | null; session?: string | null; return_code?: string | null; authorized_at?: number | null } | null; // eZePay
};
type Stage = "confirmed" | "packing" | "assigned" | "out" | "arriving" | "delivered" | "canceled";

const STEPS = ["Confirmed", "Driver assigned", "Out for delivery", "Delivered"] as const;
const STEP_OF: Record<Stage, number> = { confirmed: 0, packing: 0, assigned: 1, out: 2, arriving: 2, delivered: 3, canceled: 0 };
const HOLD = 0.96; // the progress bar waits just short of the end until the delivery is marked done

const clock = (at?: number | null) => (at ? new Date(at * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : null);
const lastAt = (o: LiveOrder | null, s: Status) => [...(o?.history ?? [])].reverse().find((h) => h.status === s)?.at ?? null;

export function Tracking({ id, initialTip = 5, slot, to }: { id: string; initialTip?: number; slot?: string; to?: string }) {
  const [tip, setTip] = useState(initialTip);
  const [editing, setEditing] = useState(false);
  // The trip report for this order.
  const [trip, setTrip] = useState<Trip | null>(null);

  // Live order from Val, polled every two seconds. null: Val doesn't have it.
  const [live, setLive] = useState<LiveOrder | null | undefined>(undefined);
  useEffect(() => {
    let stop = false;
    let timer: number | undefined;
    const poll = async () => {
      try {
        const r = await fetch(`/api/orders/${encodeURIComponent(id)}`, { cache: "no-store" });
        if (r.status === 404) setLive((l) => (l === undefined ? null : l));
        else if (r.ok) setLive(await r.json());
      } catch {}
      if (!stop) timer = window.setTimeout(poll, 2000);
    };
    poll();
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, [id]);
  // The trip report card follows the live order (its driver, hand-off and return)
  useEffect(() => {
    if (live) setTrip(buildTrip(loadOrder(id) ?? snapshotFromLive(live), live));
  }, [id, live]);
  const order = live ?? null;

  // A clock for the ETA
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const iv = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(iv);
  }, []);

  const status = order?.status ?? "confirmed";
  const driver = order?.driver ?? null;
  const outAt = lastAt(order, "out");
  const deliveredAt = lastAt(order, "delivered");
  const tripMs = (order?.eta ?? 0) * 60_000;
  const progress = status === "delivered" ? 1 : status === "out" && outAt && tripMs ? Math.min(HOLD, Math.max(0, (now - outAt * 1000) / tripMs)) : 0;
  const stage: Stage =
    status === "canceled" ? "canceled"
    : status === "delivered" ? "delivered"
    : status === "out" ? (order?.arrived_at ? "arriving" : "out")
    : driver ? "assigned"
    : status === "packed" ? "packing"
    : "confirmed";
  const step = STEP_OF[stage];
  const first = driver?.name.split(" ")[0] ?? "Your driver";
  // Minutes only while the estimate still holds; after that (or when it was never known) the window.
  const eta = stage === "out" && tripMs && progress < HOLD ? Math.max(1, Math.ceil(((1 - progress) * tripMs) / 60_000)) : null;
  const etaClock = eta && outAt ? clock(outAt + tripMs / 1000) : null;
  const packedAt = lastAt(order, "packed");
  const idChecked = !!order?.steps?.id_checked;
  const when = slot || [live?.day, live?.slot].filter(Boolean).join(" ");
  // the order's own address (a texted link carries nothing else); the link's label only until it loads
  const where = live?.address_line?.split(",")[0] || live?.address_label || to || "your address";

  // eZePay: nothing moves until the order is paid
  const unpaid = !!live?.payment && (live.payment.status === "awaiting" || live.payment.status === "returned");
  const copy: Record<Stage, { title: string; sub: string }> = {
    confirmed: unpaid
      ? { title: "Awaiting payment", sub: "Your delivery starts as soon as your eZePay bank payment goes through." }
      : { title: "Order confirmed", sub: "The Val team is packing your order." },
    packing: { title: "Your order is packed", sub: "A driver will be assigned next." },
    assigned: { title: `${first} is picking up your order`, sub: `${first} is heading to Val and will be on the way shortly.` },
    out: { title: "Out for delivery", sub: `${first} picked up your order and is on the way.` },
    arriving: { title: `${first} is at your door`, sub: "Have your ID ready. Members 21+ only, name must match the order." },
    delivered: { title: deliveredAt ? `Delivered at ${clock(deliveredAt)}` : "Delivered", sub: idChecked ? `Enjoy. ${first} checked your ID at the door.` : "Enjoy." },
    canceled: { title: "This order was canceled", sub: unpaid || live?.promo ? "You haven't been charged. Text Val if you'd like to place it again." : "Text Val with any questions about your payment, or to place it again." },
  };

  // A short "Update" banner each time the stage moves on (not on first load)
  const [toast, setToast] = useState<string | null>(null);
  const prev = useRef<Stage | null>(null);
  useEffect(() => {
    if (!order) return;
    if (prev.current && prev.current !== stage) {
      const msg: Partial<Record<Stage, string>> = {
        packing: "Your order is packed.",
        assigned: `${first} is your driver.`,
        out: `${first} picked up your order.`,
        arriving: `${first} is at your door. Have your ID ready.`,
        delivered: "Your order was delivered.",
        canceled: "Your order was canceled.",
      };
      if (msg[stage]) {
        setToast(msg[stage]!);
        const t = window.setTimeout(() => setToast(null), 5000);
        prev.current = stage;
        return () => window.clearTimeout(t);
      }
    }
    prev.current = stage;
  }, [stage, order, first]);
  useEffect(() => {
    document.title = `${live ? copy[stage].title : "Order tracking"} · Val`;
  });

  const timeline: { label: string; at: number | null; done: boolean }[] = [
    { label: "Order placed", at: order?.placed_at ?? lastAt(order, "confirmed"), done: true },
    ...(live?.payment ? [{ label: "Paid by bank (eZePay)", at: live.payment.authorized_at ?? null, done: !unpaid }] : []),
    // a driver can take the order before or after it's packed: whichever happened first comes first
    ...[
      { label: "Packed at Val", at: packedAt, done: !!packedAt },
      { label: driver ? `${driver.name} assigned` : "Driver assigned", at: order?.driver_at ?? null, done: !!driver },
    ].sort((a, b) => Number(b.done) - Number(a.done) || (a.at ?? 0) - (b.at ?? 0)),
    { label: "Out for delivery", at: outAt, done: !!outAt },
    { label: idChecked ? "Delivered, ID checked" : "Delivered", at: deliveredAt, done: status === "delivered" },
  ];

  // the member's address for the map: the live order's, else this browser's saved copy
  const mapLine = live?.address_line || trip?.route.to || "";
  const mapStops = useMemo<MapStop[]>(() => {
    if (!mapLine) return [];
    const at = ADDRESSES.find((a) => a.line === mapLine)?.location; // saved addresses carry their spot
    return [{ key: "you", label: "You", line: mapLine, ...(at ? { lat: at[1], lng: at[0] } : {}) }];
  }, [mapLine]);
  if (!live) {
    return (
      <div className="min-h-dvh">
        <ThemeSync />
        <ShopHeader />
        <main className="container-club min-h-[60vh] pt-12 pb-24" aria-live="polite">
          {live === null ? (
            <>
              <h1 className="display text-[44px] sm:text-[52px]">No live tracking for this order</h1>
              <p className="mt-3 max-w-[56ch] text-[17px]">Val doesn&rsquo;t have a delivery in progress for order {id}. Check the link, or see your past orders in your account.</p>
              <Link href="/account" className="btn btn-primary mt-8">Go to my account</Link>
            </>
          ) : (
            <p className="text-[17px] text-[var(--color-muted)]">Loading order {id}…</p>
          )}
        </main>
        <SiteFooter />
      </div>
    );
  }

  const showCar = stage !== "confirmed" && stage !== "packing" && stage !== "canceled";

  return (
    <div className="min-h-dvh">
      <ThemeSync />
      <ShopHeader />
      <main className="container-club pt-12 pb-24">
        {toast && (
          <div role="status" className="fixed inset-x-0 top-20 z-40 mx-auto flex w-fit max-w-[calc(100%-32px)] animate-[fade-up_300ms_var(--ease-out)_both] items-center gap-2.5 border border-[var(--color-hairline-strong)] bg-[var(--color-raised)] px-4 py-3 text-[14px] shadow-lg">
            <Bell size={16} className="shrink-0 text-[var(--color-brass)]" aria-hidden /> {toast}
          </div>
        )}

        <h1 key={stage} className="display animate-[fade-up_300ms_var(--ease-out)_both] text-[44px] sm:text-[52px]" aria-live="polite">
          {copy[stage].title}
        </h1>
        <p className="mt-3 text-[17px]">{copy[stage].sub}</p>
        <p className="tnum mt-2 text-[14px] text-[var(--color-muted)]">
          Order {id} · {stage === "delivered" ? "Delivered" : "Delivering"} to {where}
          {when ? ` · ${when}` : ""}
          {stage === "out" && etaClock ? ` · ETA ${etaClock}` : ""}
        </p>

        {stage === "delivered" && <RateDriver id={id} driver={driver?.name.split(" ")[0]} saved={live.rating ?? null} />}

        {/* Status steps */}
        {stage !== "canceled" && (
          <ol className="mt-10 grid grid-cols-4 gap-2" aria-label="Order status">
            {STEPS.map((s, i) => {
              const done = i < step || step === STEPS.length - 1;
              const current = i === step && !done;
              return (
                <li key={s} aria-current={current ? "step" : undefined}>
                  <div className="relative h-[3px] overflow-hidden rounded-full bg-[var(--color-hairline-strong)]">
                    <div
                      className="absolute inset-y-0 left-0 bg-[var(--color-brass)] transition-[width] duration-700"
                      style={{ width: done ? "100%" : current ? (i === 2 ? `${Math.max(8, progress * 100)}%` : "45%") : "0%" }}
                    />
                    {current && <div className="absolute inset-0 motion-safe:animate-pulse bg-[var(--color-brass)]/25" />}
                  </div>
                  <p className={`mt-3 hidden items-center gap-1.5 text-[14px] sm:flex ${i <= step ? "text-[var(--color-ivory)]" : "text-[var(--color-faint)]"}`}>
                    {done && <Check size={14} className="shrink-0 text-[var(--color-brass)]" aria-hidden />}
                    {s}
                    {done && <span className="sr-only">, complete</span>}
                    {current && <span className="sr-only">, current</span>}
                  </p>
                </li>
              );
            })}
          </ol>
        )}
        {stage !== "canceled" && (
          <p className="mt-3 text-[14px] sm:hidden" aria-hidden>
            Step {step + 1} of {STEPS.length} · {STEPS[step]}
          </p>
        )}

        <div className="mt-12 grid gap-8 lg:grid-cols-[1fr_380px]">
          <div className="flex flex-col gap-8">
            {/* Real street map: Val, the driver (a fixed demo spot) and the member, with the road route */}
            <figure className="relative overflow-hidden rounded-[var(--radius-panel)] border border-[var(--color-hairline)]">
              <DeliveryMap
                stops={mapStops}
                driver={
                  !showCar ? "none"
                  : stage === "assigned" ? "start"
                  : stage === "delivered" || order?.arrived_at ? "member"
                  : "club"
                }
                className="h-[320px] sm:h-[380px]"
                label={showCar ? (stage === "assigned" ? `Map: ${first} is picking up at Val` : `Map: ${first} is on the way to ${where}`) : "Map: your order is at Val"}
              />
              <figcaption className="px-4 py-2 text-[12px] text-[var(--color-faint)]">
                {showCar ? "The driver’s spot is shown at each step, not live." : "Your driver appears here once one is assigned."}
              </figcaption>
              {live?.tracking && (stage === "out" || stage === "arriving") && (
                <a href={live.tracking} target="_blank" rel="noreferrer" className="absolute right-3 bottom-3 inline-flex items-center gap-1.5 bg-[var(--color-raised)] px-3 py-1.5 text-[12px] ring-1 ring-[var(--color-hairline-strong)]">
                  Live driver map <ExternalLink size={12} aria-hidden />
                </a>
              )}
            </figure>

            {/* Timeline */}
            <section aria-label="Order updates" className="rounded-[var(--radius-panel)] border border-[var(--color-hairline)] bg-[var(--color-raised)] p-6">
              <h2 className="text-[15px] font-medium">Updates</h2>
              <ol className="mt-4">
                {timeline.map((t, i) => (
                  <li key={t.label} className="relative flex gap-4 pb-5 last:pb-0">
                    {i < timeline.length - 1 && <span className={`absolute top-5 left-[9px] h-[calc(100%-12px)] w-px ${timeline[i + 1].done ? "bg-[var(--color-brass)]/60" : "bg-[var(--color-hairline-strong)]"}`} aria-hidden />}
                    <span className={`relative grid size-[19px] shrink-0 place-items-center rounded-full border ${t.done ? "border-[var(--color-brass)] bg-[var(--color-brass)] text-white" : "border-[var(--color-hairline-strong)]"}`}>
                      {t.done && <Check size={11} strokeWidth={3} aria-hidden />}
                    </span>
                    <span className="flex flex-1 items-baseline justify-between gap-3 text-[14px]">
                      <span className={t.done ? "" : "text-[var(--color-faint)]"}>{t.label}</span>
                      <span className="tnum shrink-0 text-[13px] text-[var(--color-muted)]">{t.done ? clock(t.at) ?? "" : ""}</span>
                    </span>
                  </li>
                ))}
              </ol>
            </section>
          </div>

          {/* Driver card */}
          <aside className="flex flex-col gap-6" aria-label="Your driver">
            <div className="rounded-[var(--radius-panel)] border border-[var(--color-hairline)] bg-[var(--color-raised)] p-6">
              {driver ? (
                <div key={driver.name} className="flex animate-[fade-up_300ms_var(--ease-out)_both] items-center gap-4">
                  <div className="grid size-16 place-items-center rounded-full bg-[var(--color-raised-2)] ring-1 ring-[var(--color-hairline-strong)]">
                    <span className="display text-[26px] text-[var(--color-muted)]">{first[0]}</span>
                  </div>
                  <div>
                    <p className="display text-[28px] leading-none">{first}</p>
                    <p className="mt-2 inline-flex items-center gap-1.5 text-[13px] text-[var(--color-ivory)]">
                      <BadgeCheck size={16} strokeWidth={1.5} className="text-[var(--color-brass)]" aria-hidden />
                      Licensed delivery agent
                    </p>
                  </div>
                </div>
              ) : (
                <div className="flex items-center gap-4">
                  <div className="grid size-16 place-items-center rounded-full bg-[var(--color-raised-2)] ring-1 ring-[var(--color-hairline-strong)]">
                    {stage === "canceled" ? <Package size={22} className="text-[var(--color-muted)]" aria-hidden /> : <Store size={22} className="text-[var(--color-muted)]" aria-hidden />}
                  </div>
                  <div>
                    <p className="text-[16px]">{stage === "canceled" ? "No delivery" : "Driver not assigned yet"}</p>
                    <p className="mt-1 text-[13px] text-[var(--color-muted)]">{stage === "canceled" ? "This order won't be delivered." : "We'll show your driver here as soon as one picks up your order."}</p>
                  </div>
                </div>
              )}
              <dl className="mt-6 grid grid-cols-2 gap-4 border-t border-[var(--color-hairline)] pt-5">
                <div>
                  <dt className="text-[12px] text-[var(--color-muted)]">{eta ? "Estimated" : stage === "delivered" ? "Delivered" : "Window"}</dt>
                  <dd className={`num mt-1 leading-none ${eta ? "text-[26px]" : "text-[18px]"}`}>
                    {stage === "delivered" ? clock(deliveredAt) ?? "Delivered" : eta ? `${eta} min` : when.replace(/^Today /, "") || "Today"}
                  </dd>
                </div>
                <div>
                  <dt className="text-[12px] text-[var(--color-muted)]">Vehicle</dt>
                  <dd className="mt-1 text-[15px] leading-snug">
                    {driver?.vehicle ?? "Not yet"}
                    {driver?.plate && <span className="tnum mt-0.5 block text-[13px] text-[var(--color-muted)]">{driver.plate}</span>}
                  </dd>
                </div>
              </dl>
              {stage !== "canceled" && (
                <p className={`mt-5 flex items-start gap-2.5 rounded-none p-3.5 text-[14px] transition-colors ${stage === "arriving" ? "bg-[var(--color-brass)]/15" : "bg-[var(--color-canvas)]"}`}>
                  <IdCard size={18} strokeWidth={1.4} className="mt-0.5 shrink-0 text-[var(--color-brass)]" aria-hidden />
                  {stage === "delivered" ? (idChecked ? "ID checked at the door." : "Delivered to you.") : `${driver ? first : "Your driver"} will check your ID at the door.`}
                </p>
              )}

              {stage !== "canceled" && (
                <div className="mt-5 border-t border-[var(--color-hairline)] pt-5">
                  <div className="flex items-center justify-between">
                    <p className="text-[15px]">Tip{driver ? ` for ${first}` : ""}</p>
                    {!editing && (
                      <button className="btn-text inline-flex items-center gap-1 text-[14px]" onClick={() => setEditing(true)}>
                        <Pencil size={13} aria-hidden /> {money(tip)}
                      </button>
                    )}
                  </div>
                  {editing && (
                    <div className="mt-3 grid grid-cols-4 gap-2">
                      {[...new Set([initialTip, 5, 8, 12])].map((v) => (
                        <button
                          key={v}
                          onClick={() => {
                            setTip(v);
                            setEditing(false);
                          }}
                          aria-pressed={tip === v}
                          className={`tnum h-10 rounded-none border text-[14px] ${tip === v ? "border-[var(--color-brass)] bg-[var(--color-brass)]/12" : "border-[var(--color-hairline-strong)] text-[var(--color-muted)]"}`}
                        >
                          {money(v)}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {live?.payment && <PaymentCard id={id} pay={live.payment} />}

            {trip && driver && (
              <Link
                href={`/orders/${id}/trip`}
                className="group flex items-center gap-4 rounded-[var(--radius-panel)] border border-[var(--color-hairline)] bg-[var(--color-raised)] p-5 transition-colors hover:border-[var(--color-brass)]/50"
              >
                <span className="grid size-11 shrink-0 place-items-center rounded-none bg-[var(--color-brass)]/12 text-[var(--color-brass)]">
                  <FileCheck2 size={20} strokeWidth={1.5} aria-hidden />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[15px] font-medium">Delivery trip report</span>
                  <span className="tnum mt-0.5 block text-[13px] text-[var(--color-muted)]">
                    {live.trip_report
                      ? `${live.trip_report.number} · filed ${new Date(live.trip_report.filed_at * 1000).toLocaleTimeString("en-US", { timeZone: "America/Phoenix", hour: "numeric", minute: "2-digit" })}`
                      : `${trip.tripId} · ${trip.checks.filter((c) => c.status === "pass").length} of ${trip.checks.length} checks passed`}
                  </span>
                </span>
                <ChevronRight size={18} className="text-[var(--color-muted)] transition-transform group-hover:translate-x-0.5" aria-hidden />
              </Link>
            )}
          </aside>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}

/** eZePay: how the order was paid, or a link to pay (an order goes to a driver once it's paid). */
function PaymentCard({ id, pay }: { id: string; pay: NonNullable<LiveOrder["payment"]> }) {
  const paid = pay.status === "authorized" || pay.status === "settled";
  const title = paid ? (pay.status === "settled" ? "Paid · settled" : "Paid · ACH pending") : pay.status === "returned" ? `Payment returned${pay.return_code ? ` (${pay.return_code})` : ""}` : "Awaiting payment";
  return (
    <div className="flex items-center gap-4 rounded-[var(--radius-panel)] border border-[var(--color-hairline)] bg-[var(--color-raised)] p-5" data-payment={pay.status}>
      <span className={`grid size-11 shrink-0 place-items-center rounded-none ${paid ? "bg-[var(--color-brass)]/12 text-[var(--color-brass)]" : "bg-[var(--color-copper)]/12 text-[var(--color-copper)]"}`}>
        <Landmark size={20} strokeWidth={1.5} aria-hidden />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-medium">{title}</span>
        <span className="tnum mt-0.5 block text-[13px] text-[var(--color-muted)]">
          {paid ? `eZePay · ${pay.account ?? "bank"} · ${pay.id ?? ""}` : "Pay by bank with eZePay. Your driver is assigned once it's paid."}
        </span>
      </span>
      {!paid && pay.session && (
        <Link href={`/pay/ezepay/${pay.session}`} className="btn btn-sm btn-primary" aria-label={`Pay for order ${id}`}>
          Pay now
        </Link>
      )}
    </div>
  );
}
