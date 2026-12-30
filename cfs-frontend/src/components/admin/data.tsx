"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { byId, money, unitPrice } from "@/lib/data";
import type { CallStatus } from "@/lib/agent/events";

/* ------------------------------------------------------------------ types */

export type { CallStatus };

export type Line = { id: string; qty: number };
export type CartEvent = { v: number; at: number; source: string; kind: string; id?: string; qty?: number; order?: { id: string; total: number; items: number } };
export type Cart = { v: number; lines: Line[]; events: CartEvent[] };
export type Member = {
  id: string;
  first: string;
  last: string;
  email: string;
  phone: string;
  since: string;
  plan: string;
  addresses: { id: string; label: string; line: string }[];
  cart: Cart;
};
export type Call = {
  id: string;
  at: number;
  member: string | null;
  /** The cart code of the guest who asked, if it was one. */
  guest?: string | null;
  phone: string;
  via: "button" | "nora" | "inbound" | "callback";
  provider: string;
  status: CallStatus;
  resolved: boolean;
  /** Who on the team was texted the number, when a call back was needed. */
  told?: string[];
};
/** A shopper who hasn't signed in, by the cart code they read out. */
export type GuestCart = { code: string; phone: string; at: number; member: string | null; cart: Cart; details?: { name?: string; email?: string; mobile?: string } };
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
  lines: Line[];
  total: number;
  status: OrderStatus;
  driver: Driver | null;
  updated: number;
  history: { status: OrderStatus; at: number }[];
  rating?: { stars: number; comment: string; at: number } | null; // the member's rating of the driver
  onfleet?: { task?: string; error?: string } | null;
  texts?: { status: OrderStatus | "route"; at: number; sent: boolean; text?: string; reason?: string }[];
};
export type Me = { phone: string; name: string; role: "owner" | "staff"; actions: string[] };
export type Overview = { at: number; me: Me; members: Member[]; calls: Call[]; orders: Order[]; drivers: Driver[] };

/* ---------------------------------------------------------------- helpers */

export const FOLLOW_UP = new Set<CallStatus>(["requested", "missed", "unanswered", "failed"]);
export const needsFollowUp = (c: Call) => FOLLOW_UP.has(c.status) && !c.resolved;
export const ACTIVE = new Set<OrderStatus>(["confirmed", "packed", "out"]);

export function ago(sec: number, now: number) {
  const s = Math.max(0, Math.round(now / 1000 - sec));
  if (s < 10) return "just now";
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(sec * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}
export const isToday = (sec: number) => new Date(sec * 1000).toDateString() === new Date().toDateString();

export const cartTotal = (lines: Line[]) =>
  lines.reduce((s, l) => {
    const p = byId(l.id);
    return p ? s + unitPrice(p, l.qty) * l.qty : s;
  }, 0);
export const itemCount = (lines: Line[]) => lines.reduce((s, l) => s + l.qty, 0);
export const usPhone = (d: string) => `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
export const fullName = (m: Pick<Member, "first" | "last">) => [m.first, m.last].filter(Boolean).join(" ");
export const initials = (m: Pick<Member, "first" | "last">) => (m.first[0] ?? "") + (m.last[0] ?? "");

/** A paid, free or delivered order's items leaving the cart. It's the only "sync" the system makes: a real reset is a "reset". */
const isOrdered = (e: CartEvent) => e.kind === "sync" && e.source === "system";

export function eventText(e: CartEvent) {
  const name = (e.id && byId(e.id)?.name) || e.id || "";
  switch (e.kind) {
    case "add":
      return `added ${e.qty && e.qty > 1 ? `${e.qty} × ` : ""}${name}`;
    case "remove":
      return `removed ${name}`;
    case "set":
      return `set ${name} to ${e.qty}`;
    case "order":
      return `placed order ${e.order?.id ?? ""}${e.order ? ` · ${money(e.order.total)}` : ""}`;
    case "reset":
      return "cart cleared";
    case "sync":
      return isOrdered(e) ? "ordered items left the cart" : "cart replaced";
    default:
      return "updated the cart";
  }
}

export const SOURCE_LABEL: Record<string, string> = {
  sms: "by text with Val",
  web: "on the website",
  admin: "by the Val team",
  system: "reset during testing",
};
export const eventSource = (e: CartEvent) => (isOrdered(e) ? "ordered" : (SOURCE_LABEL[e.source] ?? e.source));

/* ---------------------------------------------------------------- context */

type Api = {
  data: Overview | null;
  error: string;
  now: number;
  reload: () => Promise<void>;
  member: (id: string | null) => Member | undefined;
  changeCart: (member: string, op: "add" | "set" | "remove", id: string, qty?: number) => Promise<void>;
  /** Check out a member's cart for them. Returns an error message, or the placed order and whether they were texted. */
  checkout: (
    member: string,
    plan: { day: string; slot: string; address: string; address_line: string; promo: string; notify: boolean },
  ) => Promise<{ error: string } | { order: Order; texted: { sent: boolean; reason?: string } }>;
  updateOrder: (id: string, change: { status?: OrderStatus; driver?: string | null; notify?: boolean }) => Promise<string | null>;
  /** Ring a member, or whoever a call in the queue came from. Returns an error message, or null. */
  callBack: (member: string | null, call?: string) => Promise<string | null>;
  resolveCall: (id: string, resolved: boolean) => Promise<void>;
  signOut: () => Promise<void>;
};

const Ctx = createContext<Api | null>(null);
const POLL_MS = 2000;

async function send(url: string, method: string, body: unknown) {
  const r = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
  const d = (await r?.json().catch(() => null)) as Record<string, unknown> | null;
  return { ok: !!r?.ok, d, message: (d?.message as string) ?? (r ? `HTTP ${r.status}` : "Network error") };
}

export function AdminDataProvider({ children, onSignedOut }: { children: ReactNode; onSignedOut: () => void }) {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState("");
  const [now, setNow] = useState(() => Date.now());

  const reload = useCallback(async () => {
    try {
      const r = await fetch("/api/admin/overview", { cache: "no-store" });
      if (r.status === 401) return onSignedOut();
      const d = await r.json();
      if (!r.ok) throw new Error(d.message ?? `HTTP ${r.status}`);
      setData(d);
      setError("");
    } catch (e) {
      setError((e as Error).message || "Couldn’t reach the shared store.");
    }
  }, [onSignedOut]);

  // live: poll while the tab is visible
  useEffect(() => {
    let timer: number | undefined;
    let stop = false;
    const tick = async () => {
      if (document.visibilityState === "visible") await reload();
      setNow(Date.now());
      if (!stop) timer = window.setTimeout(tick, POLL_MS);
    };
    tick();
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, [reload]);

  const api = useMemo<Api>(
    () => ({
      data,
      error,
      now,
      reload,
      member: (id) => data?.members.find((m) => m.id === id),
      changeCart: async (member, op, id, qty = 1) => {
        const { ok, d } = await send("/api/admin/cart", "POST", { member, op, id, qty });
        if (ok && d?.cart) {
          const cart = d.cart as Cart;
          setData((x) => (x ? { ...x, members: x.members.map((m) => (m.id === member ? { ...m, cart } : m)) } : x));
        }
      },
      checkout: async (member, plan) => {
        const { ok, d, message } = await send("/api/admin/checkout", "POST", { member, ...plan });
        if (!ok || !d?.order) return { error: message };
        await reload(); // the cart is now empty and the order is on the board
        return { order: d.order as Order, texted: d.texted as { sent: boolean; reason?: string } };
      },
      updateOrder: async (id, change) => {
        const { ok, d, message } = await send(`/api/admin/orders/${id}`, "PATCH", change);
        if (ok && d?.order) {
          const order = d.order as Order;
          setData((x) => (x ? { ...x, orders: x.orders.map((o) => (o.id === id ? order : o)) } : x));
          return null;
        }
        return message;
      },
      callBack: async (member, call) => {
        const { ok, message } = await send("/api/admin/callback", "POST", { member, call });
        reload();
        return ok ? null : message;
      },
      resolveCall: async (id, resolved) => {
        await send(`/api/admin/calls/${id}`, "PATCH", { resolved });
        setData((x) => (x ? { ...x, calls: x.calls.map((c) => (c.id === id ? { ...c, resolved } : c)) } : x));
      },
      signOut: async () => {
        await fetch("/api/admin/logout", { method: "POST" }).catch(() => {});
        onSignedOut();
      },
    }),
    [data, error, now, reload, onSignedOut],
  );
  return <Ctx.Provider value={api}>{children}</Ctx.Provider>;
}

export function useAdmin() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAdmin must be used inside AdminDataProvider");
  return v;
}
