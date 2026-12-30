// What the driver page shares: the backend's shapes (as cfs-ios/ClubDriver/Models.swift reads them), words and calls.
import { CLUB_AT, type LatLng } from "@/lib/geo";

export type Driver = { id: string; name: string; vehicle?: string | null; plate?: string | null };
export type Item = { id: string; qty: number; name: string; brand?: string; category?: string };
export type Order = {
  id: string;
  status: "confirmed" | "packed" | "out" | "delivered" | "canceled";
  steps: Partial<Record<"accepted" | "at_store" | "picked_up" | "arrived" | "id_checked" | "returned", number>>;
  customer: string;
  customer_full: string;
  address_label: string;
  address_line: string;
  location: [number, number] | null; // [longitude, latitude], as the backend sends it
  pickup: { name: string; address: string; location: [number, number] | null };
  slot: string;
  items: Item[];
  units: number;
  miles: number;
  minutes: number;
  pay: { base: number; distance: number; tip: number; total: number };
  problem?: { text?: string } | null;
  finished_at?: number;
  unread?: number;
  last_message?: string | null;
  /** Its place on a route the team sent: stop n of so many. Missing on an order that isn't part of one. */
  route?: { id: string; n: number; of: number } | null;
};
export type Board = { at: number; driver: Driver; offers: Order[]; active: Order[]; done: Order[]; week?: { day: string; deliveries: number; total: number }[] };
/** The pilot: drivers are paid separately, not through this page, so every amount on it is $0. The iPhone app isn't changed. */
export const unpaid = (o: Order): Order => ({ ...o, pay: { base: 0, distance: 0, tip: 0, total: 0 } });
export const unpaidBoard = (b: Board): Board => ({ ...b, offers: b.offers.map(unpaid), active: b.active.map(unpaid), done: b.done.map(unpaid), week: b.week?.map((d) => ({ ...d, total: 0 })) });
export type Stage = "toStore" | "atStore" | "toCustomer" | "atDoor";
export type Message = { id: string; from: "driver" | "member"; name: string; text: string; at: number };
export type Chat = { messages: Message[]; open: boolean };

export const stageOf = (o: Order): Stage => (o.status === "out" ? (o.steps.arrived ? "atDoor" : "toCustomer") : o.steps.at_store ? "atStore" : "toStore");

/** Where an order is picked up, as the driver reads it. */
export const placeOf = (o: Order) => (o.route && o.pickup.name) || "Val";
/** What has to be ticked before a bag can go. The quantity is part of it: one the team changes is counted again. */
export const SEALED = "sealed";
export const tickOf = (i: Item) => `${i.id}:${i.qty}`;
export const ticksFor = (o: Order) => [...o.items.map(tickOf), SEALED];

/** "6:00 – 8:00 PM" -> "8:00 PM" */
export const deliverBy = (o: Order) => (o.slot.split(/[–-]/).pop() ?? "").trim() || "ASAP";
export const cityOf = (o: Order) => {
  const parts = o.address_line.split(",").map((p) => p.trim()).filter(Boolean);
  return parts.length >= 2 ? parts[parts.length - 2] : o.address_line;
};
export const itemsText = (o: Order) => `${o.units} ${o.units === 1 ? "item" : "items"}`;
export const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });
export const milesText = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 1 });
export const clock = (unix: number) => new Date(unix * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
export const firstName = (name: string) => name.trim().split(/\s+/)[0];
export const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase();

/** [longitude, latitude] to the map's [latitude, longitude]. */
export const point = (l?: [number, number] | null): LatLng | null => (l?.length === 2 ? [l[1], l[0]] : null);
export const clubOf = (o?: Order | null): LatLng => point(o?.pickup.location) ?? CLUB_AT;
/** Straight-line meters. */
export function metersBetween(a: LatLng, b: LatLng) {
  const rad = Math.PI / 180;
  const h = Math.sin(((b[0] - a[0]) * rad) / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(((b[1] - a[1]) * rad) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}

/** Why an order couldn't be handed over (the backend's `reason` values). */
export const PROBLEMS = [
  ["no_id", "No valid ID"],
  ["under_21", "Under 21"],
  ["name_mismatch", "Name doesn’t match the order"],
  ["no_answer", "No one answered"],
  ["refused", "Member refused the order"],
] as const;

/** Where the Directions button goes. Web links that open the app when it's installed and its website when it isn't. */
export const MAPS = ["Google Maps", "Apple Maps", "Waze"] as const;
export type MapsApp = (typeof MAPS)[number];
/** The driver's choice, or the phone's usual one. */
export const mapsApp = (): MapsApp => MAPS.find((m) => m === saved.get(KEYS.maps)) ?? (/iPhone|iPad/.test(navigator.userAgent) ? "Apple Maps" : "Google Maps");
export function directions(app: MapsApp, location: [number, number] | null | undefined, address: string) {
  const at = point(location);
  const to = at ? at.join(",") : address;
  if (app === "Apple Maps") return `https://maps.apple.com/?${new URLSearchParams({ daddr: to, dirflg: "d" })}`;
  if (app === "Waze") return `https://waze.com/ul?${new URLSearchParams({ [at ? "ll" : "q"]: to, navigate: "yes" })}`;
  return `https://www.google.com/maps/dir/?${new URLSearchParams({ api: "1", destination: to, travelmode: "driving" })}`;
}

/** Remembered on this phone, under the same names as the iPhone app. */
export const KEYS = { online: "club-driver-online", username: "club-driver-username", maps: "club-driver-maps", theme: "club-driver-theme", asked: "club-driver-asked-location", ticks: "club-driver-ticks" };
export const saved = {
  get(k: string) {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set(k: string, v: string | null) {
    try {
      if (v === null) localStorage.removeItem(k);
      else localStorage.setItem(k, v);
    } catch {}
  },
};

/** A failed call, with the message to show the driver. */
export class Failed extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export async function call<T>(path: string, body?: unknown): Promise<T> {
  const r = await fetch(`/api/driver/${path}`, {
    method: body ? "POST" : "GET",
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  }).catch(() => null);
  if (!r) throw new Failed(0, "No connection. Check your signal and try again.");
  const d = (await r.json().catch(() => null)) as (T & { message?: unknown }) | null;
  if (!r.ok) throw new Failed(r.status, typeof d?.message === "string" ? d.message : r.status === 401 ? "Sign in again." : "That didn’t go through. Try again.");
  if (!d) throw new Failed(0, "Got an unexpected reply from Val. Refresh the page or try again.");
  return d;
}

/** The app's taps and buzzes, on phones whose browser can (Android). */
const buzz = (p: number | number[]) => {
  if (typeof navigator !== "undefined" && "vibrate" in navigator && navigator.userActivation?.hasBeenActive) navigator.vibrate(p);
};
export const haptics = {
  tick: () => buzz(5),
  tap: () => buzz(10),
  success: () => buzz([15, 60, 25]),
  warning: () => buzz([30, 80, 30]),
  error: () => buzz([30, 50, 30, 50, 30]),
};
