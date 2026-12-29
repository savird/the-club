"use client";

import { useSyncExternalStore } from "react";
import { ACCOUNT_EVENT, accountKey } from "@/lib/session";
import { SUBSCRIBE } from "@/lib/data";

/** One Subscribe & Save item: it arrives every `weeks` weeks, next on `next` (YYYY-MM-DD). */
export type Subscription = { id: string; qty: number; weeks: number; next: string; skipped?: boolean };

const KEY = "club-subscriptions";
const EVENT = "club-subscriptions";
const NONE: Subscription[] = [];

let cache: Subscription[] | null = null;
let cachedFor = ""; // the account the cache belongs to
function read(): Subscription[] {
  const key = accountKey(KEY);
  if (cache && cachedFor === key) return cache;
  cachedFor = key;
  try {
    const raw = localStorage.getItem(key);
    cache = raw ? (JSON.parse(raw) as Subscription[]) : NONE;
  } catch {
    cache = NONE;
  }
  return cache;
}
function write(next: Subscription[]) {
  cache = next;
  cachedFor = accountKey(KEY);
  try {
    localStorage.setItem(cachedFor, JSON.stringify(next));
  } catch {}
  window.dispatchEvent(new Event(EVENT));
}
function subscribe(cb: () => void) {
  const onStorage = (e: StorageEvent) => {
    if (e.key?.startsWith(KEY)) {
      cache = null;
      cb();
    }
  };
  window.addEventListener(EVENT, cb);
  window.addEventListener(ACCOUNT_EVENT, cb); // someone signed in or out: theirs, not the last person's
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(EVENT, cb);
    window.removeEventListener(ACCOUNT_EVENT, cb);
    window.removeEventListener("storage", onStorage);
  };
}

/* Subscribe & Save for the cart they have now: how many weeks apart, or null when it's off. One choice for the whole
 * cart, kept for this tab, so the cart, checkout and Val all show and change the same one. */
const CHOICE_KEY = "club-subscribe-choice";
let choice: number | null | undefined;
function readChoice(): number | null {
  if (choice === undefined) {
    try {
      choice = Number(sessionStorage.getItem(CHOICE_KEY)) || null;
    } catch {
      choice = null;
    }
  }
  return choice && SUBSCRIBE.weeks.includes(choice) ? choice : null;
}
export function chooseSubscribe(weeks: number | null) {
  choice = weeks;
  try {
    if (weeks) sessionStorage.setItem(CHOICE_KEY, String(weeks));
    else sessionStorage.removeItem(CHOICE_KEY);
  } catch {}
  window.dispatchEvent(new Event(CHOICE_KEY));
}
const onChoice = (cb: () => void) => {
  window.addEventListener(CHOICE_KEY, cb);
  return () => window.removeEventListener(CHOICE_KEY, cb);
};
export const useSubscribeChoice = () => [useSyncExternalStore(onChoice, readChoice, () => null), chooseSubscribe] as const;

/** YYYY-MM-DD for today plus `days`, in local time. */
export function isoIn(days: number, from = new Date()) {
  const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
const parse = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
};
export const longDate = (iso: string) =>
  parse(iso).toLocaleDateString("en-US", { weekday: "short", month: "long", day: "numeric" });
/** The delivery after `iso` for a subscription that repeats every `weeks` weeks. */
export const after = (iso: string, weeks: number) => isoIn(weeks * 7, parse(iso));
/** When a subscription will actually arrive next (a skipped delivery moves to the one after). */
export const arrives = (s: Subscription) => {
  let next = s.skipped ? after(s.next, s.weeks) : s.next;
  const today = isoIn(0);
  for (let i = 0; next < today && i < 520; i++) next = after(next, s.weeks); // roll past dates forward on schedule
  return next;
};

export function useSubscriptions() {
  const subs = useSyncExternalStore(subscribe, read, () => NONE);
  const set = (fn: (s: Subscription[]) => Subscription[]) => write(fn(read()));
  return {
    subs,
    /** Percent off every subscribed delivery. */
    pct: SUBSCRIBE.pct,
    find: (id: string) => subs.find((s) => s.id === id),
    /** Subscribe to items (or change the schedule of ones already subscribed). First delivery on `first`. */
    add: (items: { id: string; qty: number }[], weeks: number = SUBSCRIBE.default_weeks, first = isoIn(weeks * 7)) =>
      set((cur) => {
        const out = cur.filter((s) => !items.some((i) => i.id === s.id));
        return [...out, ...items.map((i) => ({ id: i.id, qty: i.qty, weeks, next: first }))];
      }),
    update: (id: string, patch: Partial<Subscription>) => set((cur) => cur.map((s) => (s.id === id ? { ...s, ...patch } : s))),
    cancel: (id: string) => set((cur) => cur.filter((s) => s.id !== id)),
  };
}
