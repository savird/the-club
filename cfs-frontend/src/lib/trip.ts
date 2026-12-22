// Delivery trip report (Arizona adult-use, demo).
// Every placed order is saved as a snapshot; the trip report is built from it with a random generator
// seeded by the order id, so the driver, vehicle and usage log are random per order but stable on reload.
// Money that matters for compliance is computed here from the catalog, never typed in.

import { ADDRESSES, COMPLIANCE, findProduct, USUAL, type Compliance } from "./data";

export { COMPLIANCE }; // from the backend (cfs-backend/data/compliance.json), via lib/data.ts
export type Vehicle = Compliance["fleet"][number];

/** What the checkout saves when an order is placed. */
export type OrderSnapshot = {
  id: string;
  placedAt: string; // ISO
  day: "Today" | "Tomorrow";
  slot: string; // e.g. "7:00–8:00 PM"
  addressId: string;
  /** Set when the member typed in an address that isn't one of their saved ones. */
  address?: { label: string; line: string };
  lines: { id: string; qty: number }[];
  charged: number; // what the member paid for products (after member pricing and discounts, before tax and tip)
  tax: number;
  tip: number;
  total: number;
};

const KEY = "club-orders";

export function newOrderId() {
  return `VL-${Math.floor(20600 + Math.random() * 79000)}`;
}

export function saveOrder(o: OrderSnapshot) {
  try {
    const all = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, OrderSnapshot>;
    all[o.id] = o;
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {}
}

export function loadOrder(id: string): OrderSnapshot | null {
  try {
    const all = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, OrderSnapshot>;
    return all[id] ?? null;
  } catch {
    return null;
  }
}

/** Orders opened by link with no snapshot (another browser, an old link) fall back to the member's usual. */
export function fallbackOrder(id: string): OrderSnapshot {
  const now = new Date();
  return {
    id,
    placedAt: now.toISOString(),
    day: "Today",
    slot: "7:00–8:00 PM",
    addressId: "home",
    lines: USUAL.lines,
    charged: USUAL.total,
    tax: 0,
    tip: 0,
    total: USUAL.total,
  };
}

// --- the live order --------------------------------------------------------

/** What the backend knows about the order (GET /api/orders/:id), as the trip report uses it. */
export type LiveOrder = {
  id: string;
  member?: string | null;
  status: "confirmed" | "packed" | "out" | "delivered" | "canceled";
  driver: { id?: string; name: string; vehicle?: string; plate?: string } | null;
  driver_at?: number | null;
  placed_at?: number;
  day?: string;
  slot?: string;
  address_label?: string;
  address_line?: string;
  lines?: { id: string; qty: number }[];
  total?: number;
  history?: { status: string; at: number }[];
  steps?: Record<string, number>;
  /** Filed by the backend when the driver finishes the delivery (or returns it); final and unchanging. */
  trip_report?: FiledTrip | null;
};

type Agent = { name: string; card: string; expires: string };
/** The filed trip report (cfs-backend/app/core/trip_report.py). Times are Unix seconds. */
export type FiledTrip = {
  number: string;
  order: string;
  outcome: "delivered" | "returned";
  filed_at: number;
  retain_until: string; // YYYY-MM-DD
  licensee: Compliance["premises"];
  agent: Agent & { id?: string };
  loader: Agent;
  order_desk: Agent;
  vehicle: Vehicle;
  consumer: { name: string; address: string; label: string; dob: string; id: { type: string; number: string; state: string; masked: string } };
  times: { placed: number | null; accepted: number; loaded: number; depart: number; arrive: number; handoff: number; end: number };
  route: { miles: number; minutes: number; description: string };
  stops: { n: number; address: string; label: string; window: string; est_arrive: number; est_depart: number; arrive: number; depart: number }[];
  id_check: {
    document: { type: string; masked: string };
    valid_id: boolean;
    name_match: boolean;
    age_21: boolean;
    dob: string;
    age: number | null;
    by: string;
    at: number;
  } | null;
  signature: { name: string; at: number } | null;
  problem: { reason: string; text: string; at: number; by: string } | null;
  returned_items: string[];
  items: { sku: string; name: string; brand: string; category: string; format: string; potency: string; qty: number; retail_each: number; retail_value: number; package: string }[];
  retail_value: number;
  weights: { flower_g: number; concentrate_g: number; thc_mg: number };
  charged: number;
  /** How it was paid (eZePay, test mode); absent on reports filed before payments existed. */
  payment?: { processor: string; method: string; id: string; account: string; status: string; trace?: string } | null;
  seal: string;
  events: { at: number; event: string; by: string; where: string; scheduled?: boolean }[];
  changes: string[];
  checks: { label: string; detail: string; cite: string; status: "pass" | "fail" }[];
  digest: string;
};

export async function fetchLiveOrder(id: string): Promise<LiveOrder | null> {
  try {
    const r = await fetch(`/api/orders/${encodeURIComponent(id)}`, { cache: "no-store" });
    return r.ok ? ((await r.json()) as LiveOrder) : null;
  } catch {
    return null;
  }
}

/** The order snapshot for a live order nobody saved in this browser. */
export function snapshotFromLive(l: LiveOrder): OrderSnapshot {
  const total = l.total ?? 0;
  return {
    id: l.id,
    placedAt: new Date((l.placed_at ?? Date.now() / 1000) * 1000).toISOString(),
    day: l.day === "Tomorrow" ? "Tomorrow" : "Today",
    slot: l.slot || "7:00–8:00 PM",
    ...(() => {
      const known = ADDRESSES.find((a) => a.label === l.address_label || a.line === l.address_line);
      if (known || !l.address_line) return { addressId: (known ?? ADDRESSES[0]).id };
      return { addressId: "other", address: { label: l.address_label || l.address_line.split(",")[0], line: l.address_line } };
    })(),
    lines: l.lines ?? [],
    charged: total,
    tax: 0,
    tip: 0,
    total,
  };
}

const at = (l: LiveOrder | null | undefined, status: string) => [...(l?.history ?? [])].reverse().find((h) => h.status === status)?.at ?? null;
/** Unix seconds -> minutes after local midnight, the unit the trip plan uses. */
const minuteOf = (unix: number) => {
  const d = new Date(unix * 1000);
  return d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60;
};

// --- seeded random ---------------------------------------------------------

function seedFrom(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
function rng(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// --- time helpers ----------------------------------------------------------

/** "7:00–8:00 PM" or "11:00 AM–12:00 PM" → minutes after midnight for start and end. */
export function parseSlot(slot: string): [number, number] {
  const [a, b] = slot.split(/[–-]/).map((s) => s.trim());
  const endMer = /PM/i.test(b) ? "PM" : "AM";
  const toMin = (s: string, fallbackMer: string) => {
    const m = s.match(/(\d{1,2}):(\d{2})\s*(AM|PM)?/i);
    if (!m) return 0;
    let h = Number(m[1]) % 12;
    const mer = (m[3] ?? fallbackMer).toUpperCase();
    if (mer === "PM") h += 12;
    return h * 60 + Number(m[2]);
  };
  return [toMin(a, endMer), toMin(b, endMer)];
}

export const clock = (min: number) => {
  const m = ((Math.round(min) % 1440) + 1440) % 1440;
  const h = Math.floor(m / 60);
  return `${((h + 11) % 12) + 1}:${String(m % 60).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};

const dateOf = (o: OrderSnapshot) => {
  const d = new Date(o.placedAt);
  if (o.day === "Tomorrow") d.setDate(d.getDate() + 1);
  return d;
};

// --- the trip --------------------------------------------------------------

export type LogEntry = {
  trip: string;
  out: number; // minutes after midnight
  back: number | null; // null while the trip is open
  stops: number;
  retailValue: number;
  driver: string;
  current?: boolean;
};

export type Check = { label: string; detail: string; cite: string; status: "pass" | "pending" | "fail" };

/** The trip's state, from the live order: before the driver leaves, on the road, handed off, back. */
export type Phase = "planned" | "transit" | "delivered" | "closed" | "canceled";

export function buildTrip(o: OrderSnapshot, live?: LiveOrder | null, nowMs = Date.now()) {
  const r = rng(seedFrom(o.id));
  const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)];
  const C = COMPLIANCE;

  // Seeded values are drawn first and always in the same order, so the report is stable on reload.
  const seededDriver = `${pick(C.drivers.first)} ${pick(C.drivers.last)}`;
  const driver = {
    name: live?.driver?.name ?? seededDriver,
    card: `FA-${String(Math.floor(100000 + r() * 899999))}`,
    phone: `(602) 555-${String(Math.floor(200 + r() * 7700)).padStart(4, "0")}`,
    assigned: !!live?.driver,
  };
  const seededVehicle = pick(C.fleet);
  // the assigned driver's car, matched to the vehicle register by plate
  const vehicle = C.fleet.find((v) => live?.driver?.plate && v.plate === live.driver.plate) ?? seededVehicle;
  const date = dateOf(o);
  const ymd = `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, "0")}${String(date.getDate()).padStart(2, "0")}`;
  const tripId = `TRP-${ymd}-${o.id.replace(/\D/g, "").slice(-4)}${String.fromCharCode(65 + Math.floor(r() * 26))}`;

  const items = o.lines
    .map((l) => ({ p: findProduct(l.id), qty: l.qty }))
    .filter((x): x is { p: NonNullable<typeof x.p>; qty: number } => !!x.p)
    .map(({ p, qty }) => ({
      id: p.id,
      name: p.name,
      brand: p.brand,
      category: p.category,
      format: p.format,
      potency: p.potency,
      qty,
      retailEach: p.retail_price,
      retailValue: Math.round(p.retail_price * qty * 100) / 100,
    }));
  // The rule caps RETAIL value, so this uses retail price, not the discounted member price.
  const retailValue = Math.round(items.reduce((s, i) => s + i.retailValue, 0) * 100) / 100;
  const units = items.reduce((s, i) => s + i.qty, 0);

  // Route and times: leave so the driver arrives inside the window, then return to the premises.
  const [winStart, winEnd] = parseSlot(o.slot);
  const driveMin = 14 + Math.floor(r() * 14);
  const depart = winStart - driveMin - 6;
  const arrive = winStart + Math.floor(r() * Math.max(10, winEnd - winStart - 20));
  const returnAt = arrive + 8 + driveMin;
  const miles = Math.round((driveMin * 0.55 + r() * 2) * 10) / 10;
  const address = o.address ?? ADDRESSES.find((a) => a.id === o.addressId) ?? ADDRESSES[0];

  // What actually happened, from the order's history. The return is logged once the drive back
  // (as long as the drive out, at least the planned time) has passed since the hand-off.
  const loadedAt = at(live, "packed");
  const outAt = at(live, "out");
  const deliveredAt = at(live, "delivered");
  const backAt = deliveredAt ? deliveredAt + Math.max(driveMin * 60, outAt ? deliveredAt - outAt : 0) : null;
  const phase: Phase =
    live?.status === "canceled" ? "canceled"
    : backAt && nowMs / 1000 >= backAt ? "closed"
    : deliveredAt ? "delivered"
    : outAt ? "transit"
    : "planned";
  const actual = {
    loaded: loadedAt ? minuteOf(loadedAt) : null,
    depart: outAt ? minuteOf(outAt) : null,
    arrive: deliveredAt ? minuteOf(deliveredAt) : null,
    back: phase === "closed" && backAt ? minuteOf(backAt) : null,
    expectedBack: backAt ? minuteOf(backAt) : null,
    driveMin: outAt && deliveredAt ? Math.max(1, Math.round((deliveredAt - outAt) / 60)) : null,
  };

  // Earlier trips by the same vehicle today: the daily usage record this trip is added to.
  const earlier: LogEntry[] = [];
  let t = 9 * 60 + Math.floor(r() * 50);
  const priorCount = Math.floor(r() * 4);
  for (let i = 0; i < priorCount; i++) {
    const len = 40 + Math.floor(r() * 50);
    if (t + len > depart - 20) break;
    earlier.push({
      trip: `TRP-${ymd}-${String(1000 + Math.floor(r() * 8999))}${String.fromCharCode(65 + Math.floor(r() * 26))}`,
      out: t,
      back: t + len,
      stops: 1 + Math.floor(r() * 3),
      retailValue: Math.round((60 + r() * 420) * 100) / 100,
      driver: `${pick(C.drivers.first)} ${pick(C.drivers.last)}`,
    });
    t += len + 30 + Math.floor(r() * 90);
  }
  const log: LogEntry[] = [
    ...earlier,
    { trip: tripId, out: actual.depart ?? depart, back: actual.back, stops: 1, retailValue, driver: driver.name, current: true },
  ];

  const cap = C.max_vehicle_retail_value;
  const checks: Check[] = [
    {
      label: "Vehicle is on the vehicle register",
      detail: `${vehicle.unit} · ${vehicle.year} ${vehicle.make} ${vehicle.model} · plate ${vehicle.plate}`,
      cite: "R9-18-312.01(A)(1)",
      status: "pass",
    },
    {
      label: "Trip added to the daily vehicle usage record",
      detail: `Date, usage period and retail value recorded (${log.length} ${log.length === 1 ? "trip" : "trips"} today on ${vehicle.unit})`,
      cite: "R9-18-312.01(A)(2)",
      status: "pass",
    },
    {
      label: `Retail value in vehicle at or under ${money0(cap)}`,
      detail: `${money2(retailValue)} on board for this trip (${Math.round((retailValue / cap) * 1000) / 10}% of limit)`,
      cite: "R9-18-312.01(C)(3)",
      status: retailValue <= cap ? "pass" : "fail",
    },
    {
      label: "Copy of the consumer's order attached to the trip plan",
      detail: `Order ${o.id}, ${units} ${units === 1 ? "item" : "items"}, attached below`,
      cite: "R9-18-312.01(B)(4)",
      status: "pass",
    },
    {
      label: "Vehicle tracking active",
      detail: `GPS unit GT-${vehicle.vin6.slice(0, 4)} reporting for ${vehicle.unit}`,
      cite: "R9-18-312(E)(5)",
      status: "pass",
    },
    {
      label: "Surveillance and recording active",
      detail: `Cabin and cargo cameras recording, device DC-${vehicle.vin6.slice(2)}`,
      cite: "R9-18-312(E)(5)",
      status: "pass",
    },
    {
      label: "Products in locked, secured storage",
      detail: "Sealed bag in the locked cargo compartment; seal number on this report",
      cite: "R9-18-312(E)(2)",
      status: "pass",
    },
    {
      label: "Vehicle available for inspection",
      detail: `Can be presented to ADHS within ${C.inspection_window_hours} hours of a request`,
      cite: "R9-18-312.01(A)(3)",
      status: "pass",
    },
    {
      label: "Age and ID verified at the door",
      detail:
        actual.arrive != null
          ? `Valid government ID checked by ${driver.name} at hand-off, ${clock(actual.arrive)}: 21+, name matches order ${o.id}`
          : "Driver checks a valid government ID (21+) at hand-off and records it here",
      cite: "R9-18-312.01(B)(6)",
      status: actual.arrive != null ? "pass" : "pending",
    },
    {
      label: "Return to premises logged",
      detail:
        actual.back != null
          ? `${vehicle.unit} back at the licensed premises at ${clock(actual.back)}; usage period closed`
          : actual.expectedBack != null
            ? `Vehicle on the way back, expected about ${clock(actual.expectedBack)}`
            : "End of usage period recorded when the vehicle is back",
      cite: "R9-18-312(F)",
      status: actual.back != null ? "pass" : "pending",
    },
  ];

  return {
    tripId,
    order: o,
    date,
    driver,
    vehicle,
    items,
    units,
    retailValue,
    cap,
    route: {
      from: C.premises.address,
      to: address.line,
      toLabel: address.label,
      depart,
      arrive,
      returnAt,
      winStart,
      winEnd,
      miles,
      driveMin,
    },
    seal: `SB-${String(Math.floor(1000000 + r() * 8999999))}`,
    log,
    checks,
    phase,
    actual,
    live: !!live,
    revision: { planned: "1 · pre-departure", transit: "2 · in transit", delivered: "3 · delivered", closed: "4 · trip closed", canceled: "1 · canceled" }[phase],
    // the latest thing that happened to the trip
    generatedAt: new Date(((phase === "closed" ? backAt : null) ?? deliveredAt ?? outAt ?? live?.driver_at ?? loadedAt ?? live?.placed_at ?? 0) * 1000 || o.placedAt),
  };
}

export type Trip = ReturnType<typeof buildTrip>;

const money0 = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const money2 = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });
