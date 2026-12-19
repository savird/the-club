"use client";

/*
 * The Club's driver app (demo). The usual delivery-app flow, on the Club's real orders:
 *   go online -> an order is offered (pay, distance, deliver-by; accept or decline before the timer runs out)
 *   -> head to the Club -> confirm the items and seal -> drive -> arrive -> check ID (21+, name matches)
 *   -> complete (or return it to the Club if the ID fails).
 * Each step goes to the backend (/api/driver/...), so the admin's Deliveries board, the member's
 * tracking page and Onfleet follow along, and Nora texts the member as the status moves.
 * Sign-in is the team sign-in; then you pick which driver you are.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronRight, IdCard, LogOut, MapPin, Navigation, Package, Power, Store, User, Wallet, X } from "lucide-react";
import { Monogram } from "@/components/brand";

type Driver = { id: string; name: string; vehicle?: string; plate?: string };
type Item = { id: string; qty: number; name: string; brand: string; category: string };
type Order = {
  id: string;
  status: "confirmed" | "packed" | "out" | "delivered" | "canceled";
  steps: Partial<Record<"accepted" | "at_store" | "picked_up" | "arrived" | "id_checked" | "returned", number>>;
  customer: string;
  customer_full: string;
  address_label: string;
  address_line: string;
  location: [number, number] | null;
  pickup: { name: string; address: string; location: [number, number] };
  day: string;
  slot: string;
  items: Item[];
  units: number;
  miles: number;
  minutes: number;
  pay: { base: number; distance: number; tip: number; total: number };
  problem?: { text: string } | null;
  finished_at?: number;
};
type Board = { at: number; driver: Driver; offers: Order[]; active: Order[]; done: Order[] };
type Stage = "to_store" | "at_store" | "to_customer" | "at_door";

const OFFER_S = 45; // seconds to accept an offer
const ME = "club-driver";
const ONLINE = "club-driver-online";

const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });
const initials = (name: string) => name.split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase();
const firstName = (name: string) => name.split(/\s+/)[0];
const byWhen = (slot: string) => (slot.split(/[–-]/).pop() ?? "").trim();
const city = (line: string) => line.split(",").slice(-2, -1)[0]?.trim() ?? "";
const clock = (unix: number) => new Date(unix * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const mapsTo = (at: [number, number] | null, text: string) =>
  `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(at ? `${at[1]},${at[0]}` : text)}`;
const store = {
  get: (k: string) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set: (k: string, v: string | null) => {
    try {
      if (v == null) localStorage.removeItem(k);
      else localStorage.setItem(k, v);
    } catch {}
  },
};

function stageOf(o: Order): Stage {
  if (o.status === "out") return o.steps.arrived ? "at_door" : "to_customer";
  return o.steps.at_store ? "at_store" : "to_store";
}

async function call<T>(path: string, body?: unknown): Promise<{ ok: boolean; status: number; data: T & { message?: string } }> {
  const r = await fetch(`/api/driver/${path}`, {
    method: body ? "POST" : "GET",
    cache: "no-store",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  }).catch(() => null);
  const data = ((await r?.json().catch(() => null)) ?? {}) as T & { message?: string };
  return { ok: !!r?.ok, status: r?.status ?? 0, data };
}

// ---------------------------------------------------------------------------

export function DriverApp() {
  const [auth, setAuth] = useState<"checking" | "out" | "in">("checking");
  const [roster, setRoster] = useState<Driver[]>([]);
  const [onfleet, setOnfleet] = useState(false);
  const [me, setMe] = useState<string | null>(null);

  const loadRoster = useCallback(async () => {
    const r = await call<{ drivers: Driver[]; onfleet: boolean }>("roster");
    if (r.status === 401) return setAuth("out");
    setRoster(r.data.drivers ?? []);
    setOnfleet(!!r.data.onfleet);
    setAuth("in");
  }, []);
  useEffect(() => {
    setMe(store.get(ME));
    loadRoster();
  }, [loadRoster]);

  const pick = (id: string | null) => {
    store.set(ME, id);
    store.set(ONLINE, null);
    setMe(id);
  };

  if (auth === "checking") return <Shell />;
  if (auth === "out") return <SignIn onIn={loadRoster} />;
  const driver = roster.find((d) => d.id === me);
  if (!driver) return <PickDriver roster={roster} onPick={pick} />;
  return <Dashing key={driver.id} driver={driver} onfleet={onfleet} onSwitch={() => pick(null)} onSignedOut={() => setAuth("out")} />;
}

function Shell({ children }: { children?: React.ReactNode }) {
  return (
    <div className="min-h-dvh bg-[var(--color-plate)] sm:py-6">
      <div className="relative mx-auto flex min-h-dvh max-w-[440px] flex-col overflow-hidden bg-[var(--color-canvas)] sm:min-h-[calc(100dvh-3rem)] sm:border sm:border-[var(--color-hairline-strong)] sm:shadow-[0_24px_60px_-24px_rgb(0_0_0/0.35)]">
        {children}
      </div>
    </div>
  );
}

function SignIn({ onIn }: { onIn: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <Shell>
      <form
        className="flex flex-1 flex-col px-6 pt-16 pb-10"
        onSubmit={async (e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          setBusy(true);
          const r = await fetch("/api/admin/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: f.get("email"), password: f.get("password") }),
          }).catch(() => null);
          setBusy(false);
          if (r?.ok) return onIn();
          setError((await r?.json().catch(() => null))?.message ?? "Couldn’t sign in. Try again.");
        }}
      >
        <Monogram size={44} />
        <p className="label-caps mt-10 text-[11px] text-[var(--color-muted)]">The Club · Driver</p>
        <h1 className="display mt-3 text-[40px] leading-none">Ready to drive?</h1>
        <p className="mt-3 text-[15px] text-[var(--color-muted)]">Demo: sign in with the team sign-in, then choose your driver.</p>
        <div className="mt-10 space-y-5">
          <div>
            <label htmlFor="d-email" className="field-label">Email</label>
            <input id="d-email" name="email" type="email" autoComplete="username" className="field" required onChange={() => setError("")} />
          </div>
          <div>
            <label htmlFor="d-pw" className="field-label">Password</label>
            <input id="d-pw" name="password" type="password" autoComplete="current-password" className="field" required onChange={() => setError("")} />
            {error && (
              <p role="alert" className="mt-2 text-[13px] text-[var(--color-clay)]">
                {error}
              </p>
            )}
          </div>
        </div>
        <button className="btn btn-lg btn-primary mt-auto w-full" disabled={busy}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </Shell>
  );
}

function PickDriver({ roster, onPick }: { roster: Driver[]; onPick: (id: string) => void }) {
  return (
    <Shell>
      <div className="px-6 pt-14 pb-10">
        <Monogram size={44} />
        <h1 className="display mt-10 text-[36px] leading-none">Who’s driving today?</h1>
        <p className="mt-3 text-[15px] text-[var(--color-muted)]">Demo: pick a driver. Orders you take show as theirs everywhere.</p>
        <ul className="mt-8 divide-y divide-[var(--color-hairline)] border-y border-[var(--color-hairline)]">
          {roster.map((d) => (
            <li key={d.id}>
              <button onClick={() => onPick(d.id)} className="flex w-full items-center gap-4 py-4 text-left hover:bg-[var(--color-ink)]/[0.04]">
                <Avatar name={d.name} />
                <span className="min-w-0 flex-1">
                  <span className="block text-[16px] font-medium">{d.name}</span>
                  <span className="block truncate text-[13px] text-[var(--color-muted)]">
                    {[d.vehicle, d.plate].filter(Boolean).join(" · ")}
                  </span>
                </span>
                <ChevronRight className="size-5 text-[var(--color-faint)]" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      </div>
    </Shell>
  );
}

function Avatar({ name, size = 44 }: { name: string; size?: number }) {
  return (
    <span
      className="grid shrink-0 place-items-center rounded-full bg-[var(--color-ink)] font-medium text-[var(--color-canvas)]"
      style={{ width: size, height: size, fontSize: size * 0.36 }}
      aria-hidden
    >
      {initials(name)}
    </span>
  );
}

// ---------------------------------------------------------------------------

function Dashing({ driver, onfleet, onSwitch, onSignedOut }: { driver: Driver; onfleet: boolean; onSwitch: () => void; onSignedOut: () => void }) {
  const [board, setBoard] = useState<Board | null>(null);
  const [online, setOnline] = useState(false);
  const [since, setSince] = useState(0);
  const [tab, setTab] = useState<"dash" | "earnings" | "account">("dash");
  const [declined, setDeclined] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState("");
  const [finished, setFinished] = useState<Order | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const offerAt = useRef<Record<string, number>>({});

  useEffect(() => {
    const s = Number(store.get(ONLINE)) || 0;
    if (s) {
      setOnline(true);
      setSince(s);
    }
    const iv = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(iv);
  }, []);

  const refresh = useCallback(async () => {
    const r = await call<Board>(`${driver.id}/board`);
    if (r.status === 401) return onSignedOut();
    if (r.ok) setBoard(r.data);
  }, [driver.id, onSignedOut]);
  useEffect(() => {
    refresh();
    const iv = window.setInterval(refresh, 2500);
    return () => window.clearInterval(iv);
  }, [refresh]);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(""), 3500);
    return () => window.clearTimeout(t);
  }, [toast]);

  const active = board?.active[0] ?? null;
  const offer = online && !active && !finished ? (board?.offers.find((o) => !declined.includes(o.id)) ?? null) : null;
  if (offer && !offerAt.current[offer.id]) offerAt.current[offer.id] = Date.now();
  const left = offer ? Math.max(0, OFFER_S - Math.floor((now - offerAt.current[offer.id]) / 1000)) : OFFER_S;

  const decline = useCallback((id: string) => setDeclined((d) => [...d, id]), []);
  useEffect(() => {
    if (offer && left === 0) {
      decline(offer.id);
      setToast("Offer expired.");
    }
  }, [offer, left, decline]);

  const goOnline = (on: boolean) => {
    if (!on && active) return setToast("Finish your delivery before going offline.");
    const t = on ? Date.now() : 0;
    store.set(ONLINE, on ? String(t) : null);
    setOnline(on);
    setSince(t);
    setDeclined([]);
  };

  const act = async (o: Order, body: Record<string, unknown>, ok?: string) => {
    setBusy(true);
    const r = await call<{ order: Order }>(`${driver.id}/orders/${o.id}`, body);
    setBusy(false);
    if (!r.ok) {
      setToast(r.data.message ?? "That didn’t go through. Try again.");
      if (r.status === 409) decline(o.id);
      refresh();
      return null;
    }
    if (ok) setToast(ok);
    await refresh();
    return r.data.order;
  };

  const today = board?.done ?? [];
  const earned = today.filter((o) => o.status === "delivered").reduce((s, o) => s + o.pay.total, 0);

  return (
    <Shell>
      {/* top bar */}
      <header className="relative z-20 flex items-center justify-between gap-3 bg-[var(--color-ink)] px-4 pt-[max(12px,env(safe-area-inset-top))] pb-3 text-[var(--color-canvas)]">
        <div className="flex items-center gap-2.5">
          <span className="[&_circle]:!stroke-[var(--color-canvas)] [&_path]:!fill-[var(--color-canvas)] [&_text]:!fill-[var(--color-canvas)]">
            <Monogram size={30} />
          </span>
          <span className="text-[13px] font-medium tracking-[0.18em] uppercase">Driver</span>
        </div>
        <span
          className={`flex items-center gap-2 rounded-full px-3 py-1 text-[12px] font-medium ${online ? "bg-[var(--color-sage)] text-white" : "bg-white/12 text-white/80"}`}
          aria-live="polite"
        >
          <span className={`size-1.5 rounded-full ${online ? "bg-white motion-safe:animate-pulse" : "bg-white/50"}`} aria-hidden />
          {online ? `Online · ${Math.max(0, Math.floor((now - since) / 60000))}m` : "Offline"}
        </span>
        <span className="tnum text-[13px] font-medium" aria-label={`Earned today ${money(earned)}`}>
          {money(earned)}
        </span>
      </header>

      <main className="relative flex flex-1 flex-col">
        {tab === "dash" && (
          <>
            <RouteMap order={active} stage={active ? stageOf(active) : null} online={online} now={now} />
            {finished ? (
              <Finished order={finished} onDone={() => setFinished(null)} />
            ) : active ? (
              <ActiveSheet
                order={active}
                busy={busy}
                now={now}
                onStep={async (body, msg) => {
                  const o = await act(active, body, msg);
                  if (o && (body.action === "delivered" || body.action === "undeliverable")) setFinished(o);
                }}
              />
            ) : online ? (
              <Sheet>
                <div className="flex items-center gap-4">
                  <span className="relative flex size-3" aria-hidden>
                    <span className="absolute inset-0 animate-ping rounded-full bg-[var(--color-sage)] opacity-60" />
                    <span className="relative size-3 rounded-full bg-[var(--color-sage)]" />
                  </span>
                  <div>
                    <p className="text-[18px] font-medium">Looking for orders</p>
                    <p className="text-[14px] text-[var(--color-muted)]">
                      {board && board.offers.length - declined.length > 0 ? "New offer coming up…" : "Stay near the Club. Orders come in as members check out."}
                    </p>
                  </div>
                </div>
                <button className="btn btn-outline btn-lg mt-6 w-full" onClick={() => goOnline(false)}>
                  <Power className="mr-2 size-4" aria-hidden /> Go offline
                </button>
              </Sheet>
            ) : (
              <Sheet>
                <p className="display text-[30px] leading-tight">Hi {firstName(driver.name)}.</p>
                <p className="mt-2 text-[15px] text-[var(--color-muted)]">
                  You’re offline. Go online to get delivery offers from the Club.
                  {board && board.offers.length > 0 ? ` ${board.offers.length} ${board.offers.length === 1 ? "order is" : "orders are"} waiting now.` : ""}
                </p>
                <button className="btn btn-lg mt-6 w-full bg-[var(--color-copper)] text-white hover:bg-[var(--color-copper-deep)]" onClick={() => goOnline(true)}>
                  Go online
                </button>
              </Sheet>
            )}
            {offer && <OfferCard offer={offer} left={left} busy={busy} onDecline={() => decline(offer.id)} onAccept={() => act(offer, { action: "accept" }, "Order accepted. Head to the Club.")} />}
          </>
        )}
        {tab === "earnings" && <Earnings done={today} earned={earned} />}
        {tab === "account" && <Account driver={driver} onfleet={onfleet} onSwitch={onSwitch} onSignedOut={onSignedOut} busy={!!active} />}

        {toast && (
          <p role="status" className="absolute inset-x-4 top-3 z-40 animate-[fade-up_250ms_var(--ease-out)_both] bg-[var(--color-ink)] px-4 py-3 text-[14px] text-[var(--color-canvas)] shadow-lg">
            {toast}
          </p>
        )}
      </main>

      {/* tabs */}
      <nav className="relative z-20 grid grid-cols-3 border-t border-[var(--color-hairline)] bg-[var(--color-canvas)] pb-[env(safe-area-inset-bottom)]" aria-label="Driver">
        {(
          [
            ["dash", "Dash", Navigation],
            ["earnings", "Earnings", Wallet],
            ["account", "Account", User],
          ] as const
        ).map(([k, label, Icon]) => (
          <button
            key={k}
            onClick={() => setTab(k)}
            aria-current={tab === k ? "page" : undefined}
            className={`flex flex-col items-center gap-1 py-2.5 text-[11px] font-medium tracking-[0.06em] uppercase ${tab === k ? "text-[var(--color-ink)]" : "text-[var(--color-faint)]"}`}
          >
            <Icon className="size-5" aria-hidden />
            {label}
          </button>
        ))}
      </nav>
    </Shell>
  );
}

function Sheet({ children }: { children: React.ReactNode }) {
  return (
    <section className="relative z-10 -mt-6 flex-1 border-t border-[var(--color-hairline)] bg-[var(--color-canvas)] px-5 pt-6 pb-6 shadow-[0_-12px_30px_-18px_rgb(0_0_0/0.35)]">
      <span className="absolute top-2 left-1/2 h-1 w-10 -translate-x-1/2 rounded-full bg-[var(--color-hairline-strong)]" aria-hidden />
      {children}
    </section>
  );
}

// --- map --------------------------------------------------------------------

const CLUB = { x: 70, y: 232 };
const HOME = { x: 336, y: 70 };
const ROUTE = [CLUB, { x: 170, y: 232 }, { x: 170, y: 150 }, { x: 262, y: 150 }, { x: 262, y: 70 }, HOME];
const APPROACH = [{ x: 20, y: 150 }, { x: 70, y: 150 }, CLUB];

function along(pts: { x: number; y: number }[], t: number) {
  const segs = pts.slice(1).map((p, i) => Math.hypot(p.x - pts[i].x, p.y - pts[i].y));
  let d = segs.reduce((a, b) => a + b, 0) * Math.min(1, Math.max(0, t));
  for (let i = 0; i < segs.length; i++) {
    if (d <= segs[i]) {
      const k = segs[i] ? d / segs[i] : 0;
      return { x: pts[i].x + (pts[i + 1].x - pts[i].x) * k, y: pts[i].y + (pts[i + 1].y - pts[i].y) * k };
    }
    d -= segs[i];
  }
  return pts[pts.length - 1];
}
const pathOf = (pts: { x: number; y: number }[]) => `M${pts.map((p) => `${p.x} ${p.y}`).join(" L")}`;

function RouteMap({ order, stage, online, now }: { order: Order | null; stage: Stage | null; online: boolean; now: number }) {
  let car = { x: 120, y: 190 };
  let label = online ? "You’re near the Club" : "Map";
  if (order && stage) {
    if (stage === "to_store") {
      const t = order.steps.accepted ? (now / 1000 - order.steps.accepted) / 240 : 0;
      car = along(APPROACH, Math.min(0.9, t));
      label = "Heading to the Club";
    } else if (stage === "at_store") {
      car = CLUB;
      label = "At the Club";
    } else if (stage === "to_customer") {
      const t = order.steps.picked_up ? (now / 1000 - order.steps.picked_up) / (Math.max(6, order.minutes - 4) * 60) : 0;
      car = along(ROUTE, Math.min(0.95, t));
      label = `Driving to ${order.customer}`;
    } else {
      car = HOME;
      label = `At ${order.customer}’s door`;
    }
  }
  const showRoute = !!order;
  return (
    <figure className="relative h-[300px] shrink-0 overflow-hidden bg-[var(--color-plate)]" aria-label={label}>
      <svg viewBox="0 0 400 300" className="size-full" preserveAspectRatio="xMidYMid slice" aria-hidden>
        <rect width="400" height="300" fill="var(--color-plate)" />
        {Array.from({ length: 9 }).map((_, c) =>
          Array.from({ length: 7 }).map((__, r) => (
            <rect key={`${c}-${r}`} x={6 + c * 46} y={6 + r * 44} width="38" height="36" rx="2" fill="var(--color-canvas)" opacity="0.55" />
          )),
        )}
        <path d="M-10 262 C 120 248, 260 270, 410 250" stroke="var(--color-canvas)" strokeWidth="14" fill="none" />
        <path d="M300 -10 L 380 310" stroke="var(--color-canvas)" strokeWidth="10" fill="none" />
        {showRoute && stage === "to_store" && <path d={pathOf(APPROACH)} stroke="var(--color-copper)" strokeWidth="4" strokeDasharray="2 7" strokeLinecap="round" fill="none" />}
        {showRoute && <path d={pathOf(ROUTE)} stroke="var(--color-ink)" strokeWidth={stage === "to_customer" || stage === "at_door" ? 4 : 2.5} opacity={stage === "to_customer" || stage === "at_door" ? 1 : 0.35} fill="none" />}
        <g transform={`translate(${CLUB.x} ${CLUB.y})`}>
          <rect x="-11" y="-11" width="22" height="22" fill="var(--color-ink)" />
          <text y="4" textAnchor="middle" fontSize="11" fill="var(--color-canvas)" fontFamily="serif">C</text>
        </g>
        {showRoute && (
          <g transform={`translate(${HOME.x} ${HOME.y})`}>
            <circle r="16" fill="var(--color-copper)" opacity={stage === "at_door" ? 0.3 : 0.15} className={stage === "to_customer" ? "motion-safe:animate-pulse" : ""} />
            <circle r="7" fill="var(--color-copper)" />
            <circle r="2.5" fill="white" />
          </g>
        )}
        {(online || order) && (
          <g transform={`translate(${car.x} ${car.y})`} style={{ transition: "transform 1s linear" }}>
            <circle r="15" fill="var(--color-sage)" opacity="0.25" className="motion-safe:animate-ping" style={{ transformOrigin: "center", transformBox: "fill-box" }} />
            <circle r="8" fill="white" stroke="var(--color-ink)" strokeWidth="2" />
            <circle r="3.5" fill="var(--color-ink)" />
          </g>
        )}
      </svg>
      <figcaption className="absolute top-3 left-3 bg-[var(--color-canvas)]/90 px-2.5 py-1 text-[12px] font-medium">{label}</figcaption>
      {!online && !order && <div className="absolute inset-0 bg-[var(--color-canvas)]/35" aria-hidden />}
    </figure>
  );
}

// --- offer ------------------------------------------------------------------

function OfferCard({ offer, left, busy, onDecline, onAccept }: { offer: Order; left: number; busy: boolean; onDecline: () => void; onAccept: () => void }) {
  const R = 22;
  const C = 2 * Math.PI * R;
  return (
    <div className="absolute inset-0 z-30 flex items-end bg-black/45 motion-safe:animate-[fade-in_200ms_both]">
      <section role="dialog" aria-modal="true" aria-labelledby="offer-pay" className="w-full bg-[var(--color-canvas)] px-5 pt-5 pb-6 motion-safe:animate-[fade-up_300ms_var(--ease-out)_both]">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="label-caps text-[10.5px] text-[var(--color-muted)]">New order · {offer.id}</p>
            <p id="offer-pay" className="tnum mt-1 text-[44px] leading-none font-semibold">{money(offer.pay.total)}</p>
            <p className="mt-1.5 text-[13px] text-[var(--color-muted)]">Guaranteed, includes {money(offer.pay.tip)} tip</p>
          </div>
          <div className="relative grid size-14 place-items-center" role="timer" aria-label={`${left} seconds to accept`}>
            <svg viewBox="0 0 56 56" className="absolute inset-0 -rotate-90" aria-hidden>
              <circle cx="28" cy="28" r={R} stroke="var(--color-hairline-strong)" strokeWidth="4" fill="none" />
              <circle cx="28" cy="28" r={R} stroke="var(--color-copper)" strokeWidth="4" fill="none" strokeDasharray={C} strokeDashoffset={C * (1 - left / OFFER_S)} style={{ transition: "stroke-dashoffset 1s linear" }} />
            </svg>
            <span className="tnum text-[15px] font-semibold">{left}</span>
          </div>
        </div>

        <dl className="tnum mt-5 grid grid-cols-3 border-y border-[var(--color-hairline)] py-3 text-center">
          <div>
            <dt className="text-[11px] text-[var(--color-muted)]">Distance</dt>
            <dd className="text-[16px] font-medium">{offer.miles} mi</dd>
          </div>
          <div className="border-x border-[var(--color-hairline)]">
            <dt className="text-[11px] text-[var(--color-muted)]">Total time</dt>
            <dd className="text-[16px] font-medium">~{offer.minutes} min</dd>
          </div>
          <div>
            <dt className="text-[11px] text-[var(--color-muted)]">Deliver by</dt>
            <dd className="text-[16px] font-medium">{byWhen(offer.slot) || "ASAP"}</dd>
          </div>
        </dl>

        <ol className="mt-4 space-y-3">
          <li className="flex gap-3">
            <Store className="mt-0.5 size-5 shrink-0" aria-hidden />
            <div>
              <p className="text-[15px] font-medium">Pick up · The Club</p>
              <p className="text-[13px] text-[var(--color-muted)]">{offer.pickup.address}</p>
            </div>
          </li>
          <li className="flex gap-3">
            <MapPin className="mt-0.5 size-5 shrink-0 text-[var(--color-copper)]" aria-hidden />
            <div>
              <p className="text-[15px] font-medium">
                Deliver · {offer.customer} {offer.address_label ? `(${offer.address_label})` : ""}
              </p>
              <p className="text-[13px] text-[var(--color-muted)]">{city(offer.address_line) || offer.address_line}</p>
            </div>
          </li>
          <li className="flex gap-3">
            <IdCard className="mt-0.5 size-5 shrink-0" aria-hidden />
            <p className="text-[13px] text-[var(--color-muted)]">
              {offer.units} {offer.units === 1 ? "item" : "items"} · ID check at the door (21+)
            </p>
          </li>
        </ol>

        <div className="mt-6 grid grid-cols-[1fr_1.6fr] gap-3">
          <button className="btn btn-outline btn-lg" onClick={onDecline} disabled={busy}>
            Decline
          </button>
          <button className="btn btn-lg bg-[var(--color-copper)] text-white hover:bg-[var(--color-copper-deep)]" onClick={onAccept} disabled={busy}>
            {busy ? "Accepting…" : "Accept"}
          </button>
        </div>
      </section>
    </div>
  );
}

// --- the delivery -----------------------------------------------------------

const STEP_NAMES: Record<Stage, string> = { to_store: "Pick up", at_store: "Pick up", to_customer: "Deliver", at_door: "Deliver" };

function ActiveSheet({ order, busy, now, onStep }: { order: Order; busy: boolean; now: number; onStep: (body: Record<string, unknown>, ok?: string) => void }) {
  const stage = stageOf(order);
  const [checked, setChecked] = useState<string[]>([]);
  const [sealed, setSealed] = useState(false);
  const [problem, setProblem] = useState(false);
  useEffect(() => {
    setChecked([]);
    setSealed(false);
    setProblem(false);
  }, [order.id, stage]);

  const pickupDone = stage === "to_customer" || stage === "at_door";
  const eta = stage === "to_customer" && order.steps.picked_up ? Math.max(1, Math.round(order.minutes - 4 - (now / 1000 - order.steps.picked_up) / 60)) : null;

  return (
    <Sheet>
      {/* progress: pick up, then deliver */}
      <ol className="mb-5 grid grid-cols-2 gap-2" aria-label="Delivery progress">
        {(["Pick up", "Deliver"] as const).map((s, i) => {
          const done = i === 0 ? pickupDone : false;
          const on = STEP_NAMES[stage] === s;
          return (
            <li key={s}>
              <span className={`block h-1 ${done ? "bg-[var(--color-ink)]" : on ? "bg-[var(--color-copper)]" : "bg-[var(--color-hairline-strong)]"}`} />
              <span className={`mt-1.5 block text-[11px] font-medium tracking-[0.06em] uppercase ${on ? "text-[var(--color-ink)]" : "text-[var(--color-faint)]"}`}>
                {s}
              </span>
            </li>
          );
        })}
      </ol>

      {stage === "to_store" && (
        <>
          <Head icon={<Store className="size-5" />} kicker={`Order ${order.id} · for ${order.customer}`} title="Head to the Club" sub={order.pickup.address} />
          <NavLink href={mapsTo(order.pickup.location, order.pickup.address)} />
          <Hint>Park in the driver bay and show your driver card at the pickup window.</Hint>
          <Primary busy={busy} onClick={() => onStep({ action: "at_store" })}>
            Arrived at the Club
          </Primary>
          <button className="btn-text mx-auto mt-4 block text-[13px]" onClick={() => onStep({ action: "drop" }, "Order unassigned. It goes back to the team.")} disabled={busy}>
            Can’t make it? Unassign this order
          </button>
        </>
      )}

      {stage === "at_store" && (
        <>
          <Head icon={<Package className="size-5" />} kicker={`Order ${order.id}`} title={`Pick up for ${order.customer}`} sub={`${order.units} ${order.units === 1 ? "item" : "items"}: check each one against the bag`} />
          <ul className="mt-4 divide-y divide-[var(--color-hairline)] border-y border-[var(--color-hairline)]">
            {order.items.map((i) => {
              const on = checked.includes(i.id);
              return (
                <li key={i.id}>
                  <label className="flex cursor-pointer items-center gap-3 py-3">
                    <input type="checkbox" className="sr-only" checked={on} onChange={() => setChecked((c) => (on ? c.filter((x) => x !== i.id) : [...c, i.id]))} />
                    <Box on={on} />
                    <span className="tnum w-7 text-[15px] font-semibold">{i.qty}×</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[15px]">{i.name}</span>
                      <span className="block truncate text-[12px] text-[var(--color-muted)]">{[i.brand, i.category].filter(Boolean).join(" · ")}</span>
                    </span>
                  </label>
                </li>
              );
            })}
            <li>
              <label className="flex cursor-pointer items-center gap-3 py-3">
                <input type="checkbox" className="sr-only" checked={sealed} onChange={() => setSealed(!sealed)} />
                <Box on={sealed} />
                <span className="text-[15px]">Bag is sealed and goes in the locked compartment</span>
              </label>
            </li>
          </ul>
          <Primary busy={busy} disabled={checked.length < order.items.length || !sealed} onClick={() => onStep({ action: "picked_up" }, `Picked up. ${firstName(order.customer)} has been told you’re on the way.`)}>
            Confirm pickup
          </Primary>
        </>
      )}

      {stage === "to_customer" && (
        <>
          <Head
            icon={<MapPin className="size-5 text-[var(--color-copper)]" />}
            kicker={`Deliver by ${byWhen(order.slot) || "ASAP"}${eta ? ` · about ${eta} min away` : ""}`}
            title={`Deliver to ${order.customer}`}
            sub={order.address_line}
          />
          <NavLink href={mapsTo(order.location, order.address_line)} />
          <Hint strong>
            <IdCard className="mr-2 inline size-4 align-[-3px]" aria-hidden />
            Hand to the member only. Check a valid ID at the door: 21+, name must match the order.
          </Hint>
          <Primary busy={busy} onClick={() => onStep({ action: "arrived" }, `${firstName(order.customer)} knows you’re here.`)}>
            Arrived at {order.address_label || "the door"}
          </Primary>
        </>
      )}

      {stage === "at_door" &&
        (problem ? (
          <Problem busy={busy} onBack={() => setProblem(false)} onPick={(reason) => onStep({ action: "undeliverable", reason })} />
        ) : (
          <IdStep order={order} busy={busy} onDone={(id_check) => onStep({ action: "delivered", id_check })} onProblem={() => setProblem(true)} />
        ))}
    </Sheet>
  );
}

function Head({ icon, kicker, title, sub }: { icon: React.ReactNode; kicker: string; title: string; sub: string }) {
  return (
    <div className="flex gap-3">
      <span className="mt-1 shrink-0" aria-hidden>
        {icon}
      </span>
      <div className="min-w-0">
        <p className="text-[12px] text-[var(--color-muted)]">{kicker}</p>
        <h2 className="display mt-0.5 text-[26px] leading-tight">{title}</h2>
        <p className="mt-1 text-[14px] text-[var(--color-muted)]">{sub}</p>
      </div>
    </div>
  );
}

function NavLink({ href }: { href: string }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="btn btn-outline btn-sm mt-4 inline-flex">
      <Navigation className="mr-2 size-3.5" aria-hidden /> Directions
    </a>
  );
}

function Hint({ children, strong }: { children: React.ReactNode; strong?: boolean }) {
  return <p className={`mt-4 border-l-2 px-3 py-2 text-[13.5px] ${strong ? "border-[var(--color-copper)] bg-[var(--color-copper)]/8" : "border-[var(--color-hairline-strong)] text-[var(--color-muted)]"}`}>{children}</p>;
}

function Primary({ children, busy, disabled, onClick }: { children: React.ReactNode; busy: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <button className="btn btn-lg mt-6 w-full bg-[var(--color-copper)] text-white hover:bg-[var(--color-copper-deep)]" onClick={onClick} disabled={busy || disabled}>
      {busy ? "One moment…" : children}
    </button>
  );
}

function Box({ on }: { on: boolean }) {
  return (
    <span className={`grid size-6 shrink-0 place-items-center border ${on ? "border-[var(--color-ink)] bg-[var(--color-ink)] text-[var(--color-canvas)]" : "border-[var(--color-hairline-strong)]"}`} aria-hidden>
      {on && <Check className="size-4" />}
    </span>
  );
}

function ageOn(dob: string) {
  const m = dob.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const t = new Date();
  let a = t.getFullYear() - Number(m[1]);
  if (t.getMonth() + 1 < Number(m[2]) || (t.getMonth() + 1 === Number(m[2]) && t.getDate() < Number(m[3]))) a--;
  return a >= 0 && a < 130 ? a : null;
}

function IdStep({ order, busy, onDone, onProblem }: { order: Order; busy: boolean; onDone: (c: Record<string, unknown>) => void; onProblem: () => void }) {
  const [validId, setValidId] = useState(false);
  const [nameMatch, setNameMatch] = useState(false);
  const [dob, setDob] = useState("");
  const age = useMemo(() => ageOn(dob), [dob]);
  const old = age != null && age >= 21;
  return (
    <>
      <Head icon={<IdCard className="size-5" />} kicker={`Order ${order.id} · ${order.units} ${order.units === 1 ? "item" : "items"}`} title="Check ID" sub="Look at the ID in person before you hand over the bag." />
      <div className="mt-4 bg-[var(--color-plate)] px-4 py-3">
        <p className="text-[11px] tracking-[0.08em] text-[var(--color-muted)] uppercase">Name on the order</p>
        <p className="mt-0.5 text-[20px] font-medium">{order.customer_full}</p>
      </div>
      <div className="mt-4">
        <label htmlFor="dob" className="field-label">Date of birth on the ID</label>
        <input id="dob" type="date" className="field" value={dob} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setDob(e.target.value)} aria-describedby="dob-age" />
        <p id="dob-age" className={`mt-1.5 text-[13px] ${age == null ? "text-[var(--color-muted)]" : old ? "text-[var(--color-sage)]" : "text-[var(--color-clay)]"}`} aria-live="polite">
          {age == null ? "Enter it to check the age." : old ? `${age} years old: OK` : `${age} years old: under 21. Don’t hand it over.`}
        </p>
      </div>
      <ul className="mt-3 divide-y divide-[var(--color-hairline)] border-y border-[var(--color-hairline)]">
        {(
          [
            [validId, setValidId, "Valid government photo ID, not expired, photo matches"],
            [nameMatch, setNameMatch, `Name on the ID is ${order.customer_full}`],
          ] as const
        ).map(([on, set, text]) => (
          <li key={text}>
            <label className="flex cursor-pointer items-center gap-3 py-3">
              <input type="checkbox" className="sr-only" checked={on} onChange={() => set(!on)} />
              <Box on={on} />
              <span className="text-[15px]">{text}</span>
            </label>
          </li>
        ))}
      </ul>
      <Primary busy={busy} disabled={!(validId && nameMatch && old)} onClick={() => onDone({ valid_id: validId, name_match: nameMatch, age_21: old, dob })}>
        Complete delivery
      </Primary>
      <button className="btn-text mx-auto mt-4 block text-[13px] text-[var(--color-clay)]" onClick={onProblem} disabled={busy}>
        Problem with this delivery
      </button>
    </>
  );
}

const PROBLEMS = [
  ["no_id", "No valid ID"],
  ["under_21", "Under 21"],
  ["name_mismatch", "Name doesn’t match the order"],
  ["no_answer", "No one answered"],
  ["refused", "Member refused the order"],
] as const;

function Problem({ busy, onBack, onPick }: { busy: boolean; onBack: () => void; onPick: (r: string) => void }) {
  const [reason, setReason] = useState<string>("");
  return (
    <>
      <Head icon={<X className="size-5 text-[var(--color-clay)]" />} kicker="Can’t hand it over" title="Return to the Club" sub="Never leave the order unattended or with someone else. Bring it back sealed." />
      <fieldset className="mt-4 divide-y divide-[var(--color-hairline)] border-y border-[var(--color-hairline)]">
        <legend className="sr-only">What happened?</legend>
        {PROBLEMS.map(([k, text]) => (
          <label key={k} className="flex cursor-pointer items-center gap-3 py-3">
            <input type="radio" name="problem" value={k} checked={reason === k} onChange={() => setReason(k)} className="size-4 accent-[var(--color-ink)]" />
            <span className="text-[15px]">{text}</span>
          </label>
        ))}
      </fieldset>
      <button className="btn btn-lg btn-primary mt-6 w-full" onClick={() => onPick(reason)} disabled={busy || !reason}>
        {busy ? "One moment…" : "Return order to the Club"}
      </button>
      <button className="btn-text mx-auto mt-4 block text-[13px]" onClick={onBack} disabled={busy}>
        Back to ID check
      </button>
    </>
  );
}

function Finished({ order, onDone }: { order: Order; onDone: () => void }) {
  const ok = order.status === "delivered";
  return (
    <Sheet>
      <div className="text-center">
        <span className={`mx-auto grid size-14 place-items-center rounded-full ${ok ? "bg-[var(--color-sage)]" : "bg-[var(--color-clay)]"} text-white`} aria-hidden>
          {ok ? <Check className="size-7" /> : <X className="size-7" />}
        </span>
        <h2 className="display mt-4 text-[30px] leading-tight">{ok ? "Delivery complete" : "Order returned"}</h2>
        {ok ? (
          <>
            <p className="tnum mt-2 text-[40px] leading-none font-semibold">+{money(order.pay.total)}</p>
            <p className="tnum mt-2 text-[13px] text-[var(--color-muted)]">
              {money(order.pay.base)} base · {money(order.pay.distance)} distance · {money(order.pay.tip)} tip
            </p>
            <p className="mt-4 text-[14px] text-[var(--color-muted)]">
              {order.id} delivered to {order.customer}. ID check saved to the trip report.
            </p>
          </>
        ) : (
          <p className="mt-3 text-[14px] text-[var(--color-muted)]">
            {order.problem?.text ?? "Couldn’t deliver"}. Bring {order.id} back to the Club sealed. The team and the member have been told.
          </p>
        )}
      </div>
      <button className="btn btn-lg btn-primary mt-8 w-full" onClick={onDone}>
        Back to dashing
      </button>
    </Sheet>
  );
}

// --- earnings and account ----------------------------------------------------

function Earnings({ done, earned }: { done: Order[]; earned: number }) {
  const delivered = done.filter((o) => o.status === "delivered");
  const sum = (k: "base" | "distance" | "tip") => delivered.reduce((s, o) => s + o.pay[k], 0);
  return (
    <div className="flex-1 overflow-y-auto px-5 pt-8 pb-8">
      <p className="label-caps text-[11px] text-[var(--color-muted)]">Today</p>
      <p className="tnum display mt-2 text-[52px] leading-none">{money(earned)}</p>
      <p className="mt-2 text-[14px] text-[var(--color-muted)]">
        {delivered.length} {delivered.length === 1 ? "delivery" : "deliveries"}
        {done.length > delivered.length ? ` · ${done.length - delivered.length} returned` : ""}
      </p>
      <dl className="tnum mt-6 grid grid-cols-3 border-y border-[var(--color-hairline)] py-3 text-center">
        {(
          [
            ["Base pay", sum("base")],
            ["Distance", sum("distance")],
            ["Tips", sum("tip")],
          ] as const
        ).map(([k, v], i) => (
          <div key={k} className={i === 1 ? "border-x border-[var(--color-hairline)]" : ""}>
            <dt className="text-[11px] text-[var(--color-muted)]">{k}</dt>
            <dd className="text-[16px] font-medium">{money(v)}</dd>
          </div>
        ))}
      </dl>
      <h2 className="mt-8 text-[13px] font-semibold tracking-[0.08em] uppercase">Deliveries</h2>
      {done.length === 0 ? (
        <p className="mt-3 text-[14px] text-[var(--color-muted)]">Nothing yet today. Go online on the Dash tab to get offers.</p>
      ) : (
        <ul className="mt-2 divide-y divide-[var(--color-hairline)]">
          {done.map((o) => (
            <li key={o.id} className="flex items-center justify-between gap-3 py-3.5">
              <div className="min-w-0">
                <p className="text-[15px] font-medium">
                  {o.customer} {o.address_label ? `· ${o.address_label}` : ""}
                </p>
                <p className="tnum text-[12.5px] text-[var(--color-muted)]">
                  {o.id}
                  {o.finished_at ? ` · ${clock(o.finished_at)}` : ""} · {o.miles} mi
                </p>
              </div>
              {o.status === "delivered" ? (
                <span className="tnum text-[15px] font-semibold">{money(o.pay.total)}</span>
              ) : (
                <span className="text-[12px] font-medium text-[var(--color-clay)]">Returned</span>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-8 text-[12px] text-[var(--color-faint)]">Demo pay: {money(5.5)} base + {money(0.65)} per mile + the member’s whole tip.</p>
    </div>
  );
}

function Account({ driver, onfleet, onSwitch, onSignedOut, busy }: { driver: Driver; onfleet: boolean; onSwitch: () => void; onSignedOut: () => void; busy: boolean }) {
  return (
    <div className="flex-1 overflow-y-auto px-5 pt-8 pb-8">
      <div className="flex items-center gap-4">
        <Avatar name={driver.name} size={60} />
        <div>
          <p className="display text-[26px] leading-tight">{driver.name}</p>
          <p className="text-[13px] text-[var(--color-muted)]">Club delivery agent</p>
        </div>
      </div>
      <dl className="mt-8 divide-y divide-[var(--color-hairline)] border-y border-[var(--color-hairline)] text-[15px]">
        {[
          ["Vehicle", driver.vehicle || "—"],
          ["Plate", driver.plate || "—"],
          ["Dispatch", onfleet ? "Onfleet connected" : "Club board (demo)"],
        ].map(([k, v]) => (
          <div key={k} className="flex justify-between gap-4 py-3">
            <dt className="text-[var(--color-muted)]">{k}</dt>
            <dd className="text-right font-medium">{v}</dd>
          </div>
        ))}
      </dl>
      <button className="btn btn-outline btn-lg mt-8 w-full" onClick={onSwitch} disabled={busy}>
        Switch driver
      </button>
      {busy && <p className="mt-2 text-center text-[12px] text-[var(--color-muted)]">Finish your delivery first.</p>}
      <button
        className="btn-text mx-auto mt-6 flex items-center text-[13px]"
        onClick={async () => {
          await fetch("/api/admin/logout", { method: "POST" }).catch(() => null);
          onSignedOut();
        }}
      >
        <LogOut className="mr-2 size-4" aria-hidden /> Sign out
      </button>
    </div>
  );
}
