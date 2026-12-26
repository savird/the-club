"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Line } from "@/components/cart";
import { useSession } from "@/lib/session";
import { TextNotices } from "./TextNotices";

type ShopState = {
  lines: Line[];
  add: (id: string, qty?: number, openCart?: boolean) => void;
  setQty: (id: string, qty: number) => void;
  remove: (id: string) => void;
  cartOpen: boolean;
  setCartOpen: (v: boolean) => void;
  chatOpen: boolean;
  setChatOpen: (v: boolean) => void;
  notices: TextNotice[];
  dismissNotice: (key: string) => void;
};

/** A change to the member's cart made somewhere else: by texting Val (only real texts, source "sms")
 *  or by the Val team in the admin (source "admin"). */
export type TextNotice = { via: "sms" | "admin" } & (
  | { key: string; kind: "add" | "remove" | "set"; id: string; qty: number }
  | { key: string; kind: "order"; order: NonNullable<CartEvent["order"]> }
);

const Ctx = createContext<ShopState | null>(null);

// Shoppers arrive with an empty cart; it fills as they browse or ask Val.
const START: Line[] = [];
const KEY = "club-cart";
const POLL_MS = 1200;

type CartEvent = {
  v: number;
  source: string;
  kind: "add" | "set" | "remove" | "sync" | "order" | "reset";
  id?: string;
  qty?: number;
  order?: { id: string; items: number; total: number; day: string; window: string; to: string; path: string };
};

const plain = (ls: Line[]) => ls.map(({ id, qty }) => ({ id, qty }));
const same = (a: Line[], b: Line[]) => JSON.stringify(plain(a)) === JSON.stringify(plain(b));

/** The cart this tab and the agent last had in common, and its version. Kept with the tab's cart, for reloads. */
type Agreed = { who: string; v: number; lines: Line[] };
const AGREED_KEY = "club-cart-agreed";
const saveAgreed = (a: Agreed) => {
  try {
    sessionStorage.setItem(AGREED_KEY, JSON.stringify(a));
  } catch {}
};
const loadAgreed = (who: string): Agreed | null => {
  try {
    const a = JSON.parse(sessionStorage.getItem(AGREED_KEY) ?? "null") as Agreed | null;
    return a?.who === who ? a : null;
  } catch {
    return null;
  }
};
const forgetAgreed = () => {
  try {
    sessionStorage.removeItem(AGREED_KEY);
  } catch {}
};

/** Two sets of changes to the same cart: lines this tab changed since `base` stay as they are here
 *  (including removed ones); every other line follows `theirs`. */
function combine(base: Line[], mine: Line[], theirs: Line[]): Line[] {
  const qty = (ls: Line[], id: string) => ls.find((l) => l.id === id)?.qty ?? 0;
  const ids = [...new Set([...theirs, ...mine].map((l) => l.id))];
  return ids
    .map((id) => ({ id, qty: qty(mine, id) !== qty(base, id) ? qty(mine, id) : qty(theirs, id) }))
    .filter((l) => l.qty > 0);
}

export function ShopProvider({ children }: { children: ReactNode }) {
  const { member, ready, memberId } = useSession();
  const who = member && memberId ? `member=${encodeURIComponent(memberId)}` : "";
  const [lines, setLines] = useState<Line[]>(START);
  const [cartOpen, setCartOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [notices, setNotices] = useState<TextNotice[]>([]);
  const dismissNotice = useCallback((key: string) => setNotices((ns) => ns.filter((n) => n.key !== key)), []);

  // Wake Val's agent as soon as the shop opens. A free host puts it to sleep when idle, and waking
  // takes a moment, so it's ready by the time someone opens the chat.
  useEffect(() => {
    fetch("/api/val/sms/info", { cache: "no-store" }).catch(() => {});
  }, []);

  // per-tab convenience only: the cart survives moving between grid and product pages
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(KEY);
      if (saved) setLines(JSON.parse(saved));
    } catch {}
    setLoaded(true);
  }, []);
  useEffect(() => {
    if (!loaded) return; // don't write the empty starting cart over the saved one
    try {
      sessionStorage.setItem(KEY, JSON.stringify(plain(lines)));
    } catch {}
  }, [lines, loaded]);

  /*
   * Members share one cart with Val's text thread, the team and their other tabs and devices. The site
   * sends its own changes to the agent and polls for everyone else's. `agreed` is the cart both sides
   * last had in common, so what this tab changed since (and hasn't sent) can be told apart from what
   * changed elsewhere: a removed item stays removed, and nobody else's change is overwritten.
   * Guests keep a cart in this tab only.
   */
  const linesRef = useRef(lines);
  linesRef.current = lines;
  const agreed = useRef<Agreed | null>(null);
  const nudge = useRef<(() => void) | null>(null); // sends this tab's change without waiting for the next poll

  // Each member has their own cart. When a different member signs in (or someone signs out), this
  // tab's cart was someone else's: start empty. A guest who joins keeps their basket.
  const lastMember = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!ready) return;
    const now = member ? memberId : undefined;
    if (lastMember.current && lastMember.current !== now) {
      setLines([]);
      linesRef.current = [];
      forgetAgreed();
    }
    lastMember.current = now;
  }, [ready, member, memberId]);

  useEffect(() => {
    if (!ready || !loaded || !member) return;
    let stop = false;
    let timer: number | undefined;
    let busy = false;
    let again = false;
    const url = `/api/val/cart?${who}`;

    const agree = (v: number, ls: Line[]) => {
      agreed.current = { who, v, lines: plain(ls) };
      saveAgreed(agreed.current);
    };
    const show = (ls: Line[], added?: Set<string>) => {
      if (same(ls, linesRef.current)) return;
      const next = ls.map((l) => ({ ...l, fresh: !!added?.has(l.id) }));
      linesRef.current = next;
      setLines(next);
    };
    const put = (ls: Line[], base: number) =>
      fetch(url, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ lines: plain(ls), base }), keepalive: true });

    /** Sends this tab's changes. Not sent if the cart moved on meanwhile (409): pull() then combines the two. */
    const push = async (from: Agreed) => {
      const sent = plain(linesRef.current);
      const r = await put(sent, from.v);
      if (r.ok && !stop) agree((await r.json()).v, sent);
    };

    const pull = async (from: Agreed | null) => {
      const r = await fetch(`${url}&since=${from?.v ?? 0}`, { cache: "no-store" });
      if (!r.ok || stop) return;
      const d: { v: number; lines: Line[]; events: CartEvent[] } = await r.json();
      if (stop) return;
      if (!from) {
        // First time this tab meets the shared cart. What's in this tab wins (a guest who just joined
        // keeps their basket); otherwise pick up the cart from the text thread.
        agree(d.v, d.lines);
        if (!linesRef.current.length) show(d.lines);
        return;
      }
      if (d.v === from.v) return;
      if (d.v < from.v) return agree(d.v, d.lines); // the agent restarted: this tab's cart is sent to it next
      // Announce what a real text or the Val team did. Rehearsal (dry-run) changes are tagged differently.
      const fromTexts: TextNotice[] = d.events.flatMap((e): TextNotice[] => {
        if (e.source !== "sms" && e.source !== "admin") return [];
        const via = e.source;
        if (e.kind === "order" && e.order) return [{ via, key: `o${e.v}`, kind: "order", order: e.order }];
        if ((e.kind === "add" || e.kind === "remove" || (e.kind === "set" && via === "admin")) && e.id)
          return [{ via, key: `e${e.v}`, kind: e.kind, id: e.id, qty: e.qty ?? 1 }];
        return [];
      });
      if (fromTexts.length) setNotices((ns) => [...ns, ...fromTexts].slice(-3));
      const added = new Set(d.events.filter((e) => e.source !== "web" && e.kind === "add" && e.id).map((e) => e.id!));
      show(combine(from.lines, linesRef.current, d.lines), added);
      agree(d.v, d.lines);
    };

    const unsent = () => !!agreed.current && !same(agreed.current.lines, linesRef.current);
    // One request at a time, so an answer that's already out of date can't undo a newer change.
    const tick = async () => {
      if (busy) {
        again = true;
        return;
      }
      busy = true;
      window.clearTimeout(timer);
      try {
        if (agreed.current && unsent()) await push(agreed.current);
        if (!stop) await pull(agreed.current);
      } catch {}
      busy = false;
      if (stop) return;
      timer = window.setTimeout(tick, again ? 0 : POLL_MS);
      again = false;
    };

    agreed.current = loadAgreed(who); // after a reload: carry on from where this tab left off
    nudge.current = tick;
    // leaving the page: send what hasn't gone out yet
    const flush = () => {
      if (agreed.current && unsent()) put(linesRef.current, agreed.current.v).catch(() => {});
    };
    window.addEventListener("pagehide", flush);
    tick();

    return () => {
      stop = true;
      nudge.current = null;
      window.removeEventListener("pagehide", flush);
      window.clearTimeout(timer);
    };
  }, [member, ready, loaded, who]);

  // send the site's own changes shortly after they're made (a cart that just came from the agent isn't a change)
  useEffect(() => {
    if (!agreed.current || same(agreed.current.lines, lines)) return;
    const t = window.setTimeout(() => nudge.current?.(), 250);
    return () => window.clearTimeout(t);
  }, [lines]);

  const add = useCallback((id: string, qty = 1, openCart = true) => {
    setLines((ls) =>
      ls.some((l) => l.id === id)
        ? ls.map((l) => (l.id === id ? { ...l, qty: l.qty + qty, fresh: true } : { ...l, fresh: false }))
        : [...ls.map((l) => ({ ...l, fresh: false })), { id, qty, fresh: true }],
    );
    if (openCart) setCartOpen(true);
  }, []);
  const setQty = useCallback(
    (id: string, qty: number) => setLines((ls) => ls.map((l) => (l.id === id ? { ...l, qty, fresh: false } : l))),
    [],
  );
  const remove = useCallback((id: string) => setLines((ls) => ls.filter((l) => l.id !== id)), []);

  const value = useMemo(
    () => ({ lines, add, setQty, remove, cartOpen, setCartOpen, chatOpen, setChatOpen, notices, dismissNotice }),
    [lines, add, setQty, remove, cartOpen, chatOpen, notices, dismissNotice],
  );
  return (
    <Ctx.Provider value={value}>
      {children}
      <TextNotices />
    </Ctx.Provider>
  );
}

export function useShop() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useShop must be used inside ShopProvider");
  return v;
}
