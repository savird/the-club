"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { BadgeCheck, Bell, Check, ChevronRight, ExternalLink, FileCheck2, IdCard, Package, Pencil, Store } from "lucide-react";
import { ADDRESSES, money } from "@/lib/data";
import { SiteFooter } from "@/components/SiteChrome";
import { ShopHeader } from "@/components/shop/ShopHeader";
import { ThemeSync } from "@/components/shop/ThemeToggle";
import { buildTrip, fallbackOrder, loadOrder, snapshotFromLive, type Trip } from "@/lib/trip";

/*
 * Order tracking, live. The Club team works the order in the admin (packed, driver assigned, out,
 * delivered) or the driver does in Onfleet; this page polls every two seconds and moves through the
 * stages a member expects from a delivery app:
 *   confirmed -> packing -> driver assigned -> on the way -> almost there -> delivered
 * Times come from the order's own history, so a reload shows the same thing. An order the Club
 * doesn't have (an old link, the demo without the backend) plays a short scripted version.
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
  tracking?: string | null;
};
type Stage = "confirmed" | "packing" | "assigned" | "out" | "arriving" | "delivered" | "canceled";

const STEPS = ["Confirmed", "Packed", "Driver assigned", "On the way", "Delivered"] as const;
const STEP_OF: Record<Stage, number> = { confirmed: 0, packing: 1, assigned: 2, out: 3, arriving: 3, delivered: 4, canceled: 0 };
const LIVE_TRIP_MS = 12 * 60_000; // how long the drive is shown to take once the driver leaves the Club
const DEMO_TRIP_MS = 40_000;
const ARRIVING = 0.85; // share of the drive after which the driver is "almost there"
const HOLD = 0.96; // the car waits just short of the door until the delivery is marked done

// Route through a fictional street grid, in map units (0–600 × 0–380)
const ROUTE: [number, number][] = [
  [70, 300], [70, 230], [210, 230], [210, 150], [360, 150], [360, 90], [500, 90], [500, 140],
];

function pointAt(t: number) {
  const segs = ROUTE.slice(1).map((p, i) => {
    const a = ROUTE[i];
    return { a, b: p, len: Math.hypot(p[0] - a[0], p[1] - a[1]) };
  });
  const total = segs.reduce((s, x) => s + x.len, 0);
  let d = t * total;
  for (const s of segs) {
    if (d <= s.len) {
      const k = d / s.len;
      return [s.a[0] + (s.b[0] - s.a[0]) * k, s.a[1] + (s.b[1] - s.a[1]) * k] as const;
    }
    d -= s.len;
  }
  return ROUTE[ROUTE.length - 1];
}

const clock = (at?: number | null) => (at ? new Date(at * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : null);
const lastAt = (o: LiveOrder | null, s: Status) => [...(o?.history ?? [])].reverse().find((h) => h.status === s)?.at ?? null;

/** The scripted order for links the Club doesn't know: walks every stage in under a minute. */
function useScripted(enabled: boolean, driver: Driver | null) {
  const [o, setO] = useState<LiveOrder | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const t0 = Date.now() / 1000;
    const base: LiveOrder = { id: "", status: "confirmed", driver: null, placed_at: t0, history: [{ status: "confirmed", at: t0 }] };
    setO(base);
    const at = (s: number) => t0 + s;
    const steps: [number, (p: LiveOrder) => LiveOrder][] = [
      [3, (p) => ({ ...p, status: "packed", history: [...p.history!, { status: "packed", at: at(3) }] })],
      [6, (p) => ({ ...p, driver, driver_at: at(6) })],
      [9, (p) => ({ ...p, status: "out", history: [...p.history!, { status: "out", at: at(9) }] })],
      [9 + DEMO_TRIP_MS / 1000, (p) => ({ ...p, status: "delivered", history: [...p.history!, { status: "delivered", at: at(9 + DEMO_TRIP_MS / 1000) }] })],
    ];
    const timers = steps.map(([s, f]) => window.setTimeout(() => setO((p) => (p ? f(p) : p)), s * 1000));
    return () => timers.forEach(clearTimeout);
  }, [enabled, driver]);
  return o;
}

export function Tracking({ id, initialTip = 5, slot, to }: { id: string; initialTip?: number; slot?: string; to?: string }) {
  const [tip, setTip] = useState(initialTip);
  const [editing, setEditing] = useState(false);
  // The trip report for this order (driver and vehicle are drawn at random per order).
  const [trip, setTrip] = useState<Trip | null>(null);

  // Live order from the Club, polled every two seconds. null: the Club doesn't have it.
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
    if (live === undefined) return;
    setTrip(buildTrip(loadOrder(id) ?? (live ? snapshotFromLive(live) : fallbackOrder(id)), live));
  }, [id, live]);
  const demoDriver = useMemo<Driver | null>(
    () => (trip ? { name: trip.driver.name, vehicle: `${trip.vehicle.color} ${trip.vehicle.make} ${trip.vehicle.model}`, plate: trip.vehicle.plate } : null),
    [trip],
  );
  const scripted = useScripted(live === null && !!demoDriver, demoDriver);
  const order = live ?? scripted;
  const tripMs = live ? LIVE_TRIP_MS : DEMO_TRIP_MS;

  // A clock for the moving car and the ETA
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const iv = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(iv);
  }, []);

  const status = order?.status ?? "confirmed";
  const driver = order?.driver ?? null;
  const outAt = lastAt(order, "out");
  const deliveredAt = lastAt(order, "delivered");
  const progress = status === "delivered" ? 1 : status === "out" && outAt ? Math.min(HOLD, Math.max(0, (now - outAt * 1000) / tripMs)) : 0;
  const stage: Stage =
    status === "canceled" ? "canceled"
    : status === "delivered" ? "delivered"
    : status === "out" ? (progress >= ARRIVING || order?.arrived_at ? "arriving" : "out")
    : driver ? "assigned"
    : status === "packed" ? "packing"
    : "confirmed";
  const step = STEP_OF[stage];
  const first = driver?.name.split(" ")[0] ?? "Your driver";
  const eta = Math.max(1, Math.ceil(((1 - progress) * tripMs) / 60_000));
  const etaClock = outAt ? clock(outAt + tripMs / 1000) : null;
  // a saved address by its label; a typed-in one arrives as its street line
  const known = ADDRESSES.find((x) => x.label === to);
  const where = known ? known.line.split(",")[0] : to || (ADDRESSES.find((x) => x.id === "home")?.line.split(",")[0] ?? "");

  const copy: Record<Stage, { title: string; sub: string }> = {
    confirmed: { title: "Order confirmed", sub: "The Club team is packing your order." },
    packing: { title: "Your order is packed", sub: "Finding your driver now." },
    assigned: { title: `${first} is picking up your order`, sub: `${first} is heading to the Club and will be on the way shortly.` },
    out: { title: `Arriving in about ${eta} min`, sub: `${first} picked up your order and is on the way.` },
    arriving: order?.arrived_at
      ? { title: `${first} is at your door`, sub: "Have your ID ready. Members 21+ only, name must match the order." }
      : { title: `${first} is almost there`, sub: "Have your ID ready. Members 21+ only, name must match the order." },
    delivered: { title: deliveredAt ? `Delivered at ${clock(deliveredAt)}` : "Delivered", sub: `Enjoy. ${first} checked your ID at the door.` },
    canceled: { title: "This order was canceled", sub: "You haven't been charged. Text Nora if you'd like to place it again." },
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
        arriving: `${first} is almost there. Have your ID ready.`,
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
    document.title = `${copy[stage].title} · The Club`;
  });

  const timeline: { label: string; at: number | null; done: boolean }[] = [
    { label: "Order placed", at: order?.placed_at ?? lastAt(order, "confirmed"), done: true },
    { label: "Packed at the Club", at: lastAt(order, "packed"), done: step >= 1 },
    { label: driver ? `${driver.name} assigned` : "Driver assigned", at: order?.driver_at ?? null, done: step >= 2 },
    { label: "Picked up, on the way", at: outAt, done: step >= 3 },
    { label: "Delivered, ID checked", at: deliveredAt, done: step >= 4 },
  ];

  const [x, y] = pointAt(progress);
  const routeD = useMemo(() => "M" + ROUTE.map((p) => p.join(" ")).join(" L"), []);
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
          Order {id} · Delivering to {where}
          {slot ? ` · ${slot}` : ""}
          {stage === "out" && etaClock ? ` · ETA ${etaClock}` : ""}
        </p>

        {/* Status steps */}
        {stage !== "canceled" && (
          <ol className="mt-10 grid grid-cols-5 gap-2" aria-label="Order status">
            {STEPS.map((s, i) => {
              const done = i < step || (i === 4 && step === 4);
              const current = i === step && step < 4;
              return (
                <li key={s} aria-current={current ? "step" : undefined}>
                  <div className="relative h-[3px] overflow-hidden rounded-full bg-[var(--color-hairline-strong)]">
                    <div
                      className="absolute inset-y-0 left-0 bg-[var(--color-brass)] transition-[width] duration-700"
                      style={{ width: done ? "100%" : current ? (i === 3 ? `${Math.max(8, progress * 100)}%` : "45%") : "0%" }}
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
            {/* Mock map */}
            <figure className="relative overflow-hidden rounded-[var(--radius-panel)] border border-[var(--color-hairline)] bg-[var(--map-ground)]">
              <svg
                viewBox="0 0 600 380"
                className="block w-full"
                role="img"
                aria-label={showCar ? (stage === "assigned" ? `Map: ${first} is at the Club` : `Map: ${first} is ${Math.round(progress * 100)}% of the way to you`) : "Map: your order is at the Club"}
              >
                <defs>
                  <pattern id="blocks" width="70" height="70" patternUnits="userSpaceOnUse">
                    <rect width="70" height="70" style={{ fill: "var(--map-ground)" }} />
                    <rect x="6" y="6" width="58" height="58" rx="4" style={{ fill: "var(--map-block)" }} />
                  </pattern>
                </defs>
                <rect width="600" height="380" fill="url(#blocks)" />
                <path d="M0 330 C 140 300, 260 360, 600 310" style={{ stroke: "var(--map-road)" }} strokeWidth="26" fill="none" />
                <path d="M430 0 L 560 380" style={{ stroke: "var(--map-road)" }} strokeWidth="14" fill="none" />
                <path d={routeD} style={{ stroke: "var(--color-ivory)" }} strokeOpacity="0.12" strokeWidth="5" fill="none" strokeLinejoin="round" />
                <path
                  d={routeD}
                  strokeWidth="3"
                  fill="none"
                  strokeLinejoin="round"
                  pathLength={1}
                  strokeDasharray="1"
                  strokeDashoffset={1 - progress}
                  style={{ stroke: "var(--color-brass)", transition: "stroke-dashoffset 1000ms linear" }}
                />
                {/* Destination */}
                <g transform="translate(500 140)">
                  <circle r="14" style={{ fill: "var(--color-brass)" }} opacity={stage === "arriving" ? 0.35 : 0.18} className={stage === "arriving" ? "motion-safe:animate-pulse" : ""} />
                  <circle r="6" style={{ fill: "var(--color-ivory)", stroke: "var(--map-road)" }} strokeWidth="2" />
                </g>
                <text x="500" y="172" textAnchor="middle" style={{ fill: "var(--color-muted)" }} fontSize="12" fontFamily="var(--font-cormorant)">You</text>
                {/* The Club */}
                <rect x="60" y="290" width="20" height="20" rx="3" style={{ fill: "var(--color-muted)" }} className={!showCar ? "motion-safe:animate-pulse" : ""} />
                <text x="70" y="328" textAnchor="middle" style={{ fill: "var(--color-muted)" }} fontSize="12" fontFamily="var(--font-cormorant)">The Club</text>
                {/* Driver */}
                {showCar && (
                  <g style={{ transform: `translate(${x}px, ${y}px)`, transition: "transform 1000ms linear" }}>
                    <circle r="16" style={{ fill: "var(--color-brass)" }} opacity="0.2" className="motion-safe:animate-pulse" />
                    <circle r="8" style={{ fill: "var(--color-brass)", stroke: "var(--map-road)" }} strokeWidth="3" />
                  </g>
                )}
              </svg>
              <figcaption className="px-4 pb-3 text-[12px] text-[var(--color-faint)] sm:absolute sm:bottom-3 sm:left-4 sm:p-0">Illustrative map. Not real driver tracking.</figcaption>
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
                  <dt className="text-[12px] text-[var(--color-muted)]">{stage === "out" || stage === "arriving" ? "ETA" : stage === "delivered" ? "Delivered" : "Window"}</dt>
                  <dd className={`num mt-1 leading-none ${stage === "out" || stage === "arriving" ? "text-[26px]" : "text-[18px]"}`}>
                    {stage === "delivered" ? clock(deliveredAt) ?? "Delivered" : stage === "out" || stage === "arriving" ? `${eta} min` : slot ? slot.replace(/^Today /, "") : "Tonight"}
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
                  {stage === "delivered" ? "ID checked at the door." : `${driver ? first : "Your driver"} will check your ID at the door.`}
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

            {trip && (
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
                    {trip.tripId} · {trip.checks.filter((c) => c.status === "pass").length} of {trip.checks.length} checks passed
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
