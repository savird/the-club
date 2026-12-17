// Server-only: carts and the call log, in the same shape the agent keeps them (agent/cart_store.py,
// agent/call_log.py), so a change here reaches the member's open site within a second.
import { byId } from "@/lib/data";
import { loadData } from "@/lib/data-server";
import { kvGet, kvMGet, kvSet } from "./kv";

export type CartLine = { id: string; qty: number };
export type CartEvent = { v: number; at: number; source: string; kind: string; id?: string; qty?: number; order?: Record<string, unknown> };
export type Cart = { v: number; lines: CartLine[]; events: CartEvent[] };
export type Call = {
  id: string;
  at: number;
  member: string | null;
  phone: string;
  via: "button" | "nora" | "inbound" | "callback";
  provider: string;
  status: "ringing" | "connected" | "missed" | "unanswered" | "failed";
  resolved: boolean;
  updated: number;
};

const CART = "club:cart:";
const CART_TTL = 60 * 60 * 24 * 14;
const MAX_EVENTS = 60;
const CALLS = "club:calls";
const CALLS_TTL = 60 * 60 * 24 * 30;
const empty = (): Cart => ({ v: 0, lines: [], events: [] });

export async function carts(ids: string[]): Promise<Record<string, Cart>> {
  const all = await kvMGet<Cart>(ids.map((id) => CART + id));
  return Object.fromEntries(ids.map((id, i) => [id, all[i] ?? empty()]));
}

/** One change by the Club team: add / set / remove. Same rules and event shape as the agent. */
export async function changeCart(member: string, op: "add" | "set" | "remove", id: string, qty: number) {
  await loadData();
  if (!byId(id)) throw new Error("No such product.");
  const cart = (await kvGet<Cart>(CART + member)) ?? empty();
  const line = cart.lines.find((l) => l.id === id);
  if (op === "add") {
    if (line) line.qty += qty;
    else cart.lines.push({ id, qty });
  } else if (op === "set" && line) {
    if (qty <= 0) cart.lines = cart.lines.filter((l) => l !== line);
    else line.qty = qty;
  } else if (op === "remove" && line) {
    cart.lines = cart.lines.filter((l) => l !== line);
  } else {
    return cart;
  }
  cart.v += 1;
  cart.events.push({ v: cart.v, at: Date.now() / 1000, source: "admin", kind: op === "set" && qty <= 0 ? "remove" : op, id, qty });
  cart.events = cart.events.slice(-MAX_EVENTS);
  await kvSet(CART + member, cart, CART_TTL);
  return cart;
}

export async function calls(): Promise<Call[]> {
  return (await kvGet<Call[]>(CALLS)) ?? [];
}

export async function updateCall(id: string, fields: Partial<Pick<Call, "resolved" | "status">>) {
  const all = await calls();
  const c = all.find((x) => x.id === id);
  if (!c) return null;
  Object.assign(c, fields, { updated: Date.now() / 1000 });
  await kvSet(CALLS, all, CALLS_TTL);
  return c;
}

export async function logCall(entry: Omit<Call, "at" | "updated" | "resolved">) {
  const all = await calls();
  const now = Date.now() / 1000;
  all.unshift({ ...entry, at: now, updated: now, resolved: false });
  await kvSet(CALLS, all.slice(0, 200), CALLS_TTL);
}

/* ------------------------------------------------------------- deliveries */

export type OrderStatus = "confirmed" | "packed" | "out" | "delivered" | "canceled";
export type Driver = { id: string; name: string; vehicle: string; plate: string };
export type Order = {
  id: string;
  member: string | null;
  source: "web" | "sms" | "admin";
  placed_at: number;
  day: string;
  slot: string;
  address_label: string;
  address_line: string;
  lines: CartLine[];
  total: number;
  status: OrderStatus;
  driver: Driver | null;
  updated: number;
  history: { status: OrderStatus; at: number }[];
  /** Delivery texts Nora sent the member (or tried to), newest last. */
  texts?: OrderText[];
};
export type OrderText = { status: OrderStatus; at: number; sent: boolean; text?: string; reason?: string };

const ORDERS = "club:orders";
const ORDERS_TTL = 60 * 60 * 24 * 60;

export async function orders(): Promise<Order[]> {
  return (await kvGet<Order[]>(ORDERS)) ?? [];
}

/** Move an order along or assign its driver. The member's tracking page follows within seconds. */
export async function updateOrder(id: string, change: { status?: OrderStatus; driver?: Driver | null }) {
  const all = await orders();
  const o = all.find((x) => x.id === id);
  if (!o) return null;
  const now = Date.now() / 1000;
  if (change.driver !== undefined) o.driver = change.driver;
  if (change.status && change.status !== o.status) {
    o.status = change.status;
    o.history = [...(o.history ?? []), { status: change.status, at: now }];
  }
  o.updated = now;
  await kvSet(ORDERS, all, ORDERS_TTL);
  return o;
}

/** Record a delivery text on its order, so the board can show whether the member was told. */
export async function noteOrderText(id: string, t: Omit<OrderText, "at">) {
  const all = await orders();
  const o = all.find((x) => x.id === id);
  if (!o) return null;
  o.texts = [...(o.texts ?? []), { ...t, at: Date.now() / 1000 }].slice(-10);
  await kvSet(ORDERS, all, ORDERS_TTL);
  return o;
}
