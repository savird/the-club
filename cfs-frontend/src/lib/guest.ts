"use client";

import { useSyncExternalStore } from "react";

/*
 * Who a signed-out shopper is to the server. `id` opens their cart and never leaves this browser;
 * `code` is four characters they can read to the team on the phone, so staff find the right cart.
 * Made the first time it's needed (something in the cart, or a call), not on every visit.
 */
export type Guest = { id: string; code: string };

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
      if (g?.id && g.code) guest = g;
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

/** Forget the guest: they joined, or the server no longer has their cart. */
export const clearGuest = () => write(null);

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
