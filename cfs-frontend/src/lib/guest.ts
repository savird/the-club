"use client";

import { useSyncExternalStore } from "react";

/*
 * Who a signed-out shopper is to the server. `id` opens their cart and never leaves this browser; what
 * they read to the team on the phone is a short code that expires (cartCode() below).
 * Made the first time it's needed (something in the cart, or a call), not on every visit.
 */
export type Guest = { id: string };

const KEY = "club-guest";
let guest: Guest | null = null;
let loaded = false;
let making: Promise<Guest | null> | null = null;
const listeners = new Set<() => void>();

function read(): Guest | null {
  if (!loaded && typeof window !== "undefined") {
    loaded = true;
    try {
      const g = JSON.parse(localStorage.getItem(KEY) ?? "null") as Guest | null;
      if (g?.id) guest = { id: g.id };
    } catch {}
  }
  return guest;
}

function write(g: Guest | null) {
  loaded = true;
  guest = g;
  try {
    if (g) localStorage.setItem(KEY, JSON.stringify(g));
    else localStorage.removeItem(KEY);
  } catch {}
  listeners.forEach((l) => l());
}

export const currentGuest = read;

/** This browser's guest, made now if there isn't one. Null if the server can't be reached. */
export async function ensureGuest(): Promise<Guest | null> {
  const g = read();
  if (g) return g;
  making ??= fetch("/api/val/guests", { method: "POST" })
    .then((r) => (r.ok ? (r.json() as Promise<Guest>) : null))
    .then((made) => {
      if (made) write(made);
      return made;
    })
    .catch(() => null)
    .finally(() => (making = null));
  return making;
}

let expired = "";
/** Whether this tab found that guest's cart gone from the server. Otherwise another tab let it go: it joined an account. */
export const hasExpired = (id: string) => expired === id;

/** Forget this guest: they joined, or (gone) the server no longer has their cart. A newer guest, made by another tab, stays. */
export function clearGuest(id: string, gone = false) {
  if (gone) expired = id;
  loaded = false;
  guest = null;
  if (read()?.id === id) write(null);
  else listeners.forEach((l) => l());
}

export function useGuest(): Guest | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      // another tab made or cleared it
      const onStorage = (e: StorageEvent) => {
        if (e.key !== KEY) return;
        loaded = false;
        guest = null;
        l();
      };
      window.addEventListener("storage", onStorage);
      return () => {
        listeners.delete(l);
        window.removeEventListener("storage", onStorage);
      };
    },
    read,
    () => null,
  );
}

export type CartCode = { code: string; expires: number /* seconds */ };

/** The code this shopper reads out so the team can open their cart: a member's own, or this browser's guest's. */
export async function cartCode(memberId?: string): Promise<CartCode | null> {
  const ask = (who: string) => fetch(`/api/val/cart-code?${who}`, { method: "POST", cache: "no-store" });
  try {
    if (memberId) {
      const r = await ask(`member=${encodeURIComponent(memberId)}`);
      return r.ok ? await r.json() : null;
    }
    for (let again = false; ; again = true) {
      const g = await ensureGuest();
      if (!g) return null;
      const r = await ask(`guest=${encodeURIComponent(g.id)}`);
      if (r.ok) return await r.json();
      if (r.status !== 404 || again) return null;
      clearGuest(g.id, true); // the server no longer has that cart: start a new one, which the page fills with what's here
    }
  } catch {
    return null;
  }
}
