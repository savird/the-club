"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Line } from "@/components/cart";
import { listen, type Live } from "@/lib/changes";
import { clearGuest, currentGuest, ensureGuest, useGuest } from "@/lib/guest";
import { useSession } from "@/lib/session";
import { TextNotices } from "./TextNotices";

type ShopState = {
  lines: Line[];
  /** The cart couldn't be loaded, so having no lines doesn't mean it's empty. It's asked for again until it can. */
  cartUnknown: boolean;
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
const POLL_MS = 1200; // while nothing tells this page that the cart changed
const CHECK_MS = 20_000; // while something does: only in case a signal was lost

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

const guestWho = (id: string) => `guest=${encodeURIComponent(id)}`;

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
  const { member, ready, unreachable, memberId, recheck } = useSession();
  const guest = useGuest();
  const who = member && memberId ? `member=${encodeURIComponent(memberId)}` : !member && guest ? guestWho(guest.id) : "";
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
  // From a failed answer until the next good one, so it doesn't look empty in between.
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (unreachable) setFailed(true);
    else if (ready && !who) setFailed(false); // a guest who has no cart yet
  }, [unreachable, ready, who]);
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
   * Members share one cart with Val's text thread, the team and their other tabs and devices. Guests have
   * one too (so the team can help them on a call), made once there's something in it. The site
   * sends its own changes to the agent. For everyone else's it's told when to look (lib/changes.ts), or polls. `agreed` is the cart both sides
   * last had in common, so what this tab changed since (and hasn't sent) can be told apart from what
   * changed elsewhere: a removed item stays removed, and nobody else's change is overwritten.
   * A guest who joins or signs in takes their cart with them.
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
    if (ready && loaded && !member && !guest && lines.length) void ensureGuest();
  }, [ready, loaded, member, guest, lines]);

  useEffect(() => {
    if (!ready || !loaded || !who) return;
    let stop = false;
    let timer: number | undefined;
    let busy = false;
    let again = false;
    let told = false; // signals are arriving
    let hearing: { topic: string; end: () => void } | null = null;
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

    /** Hear about changes from now on, but only while this tab is on screen. */
    const hear = (live?: Live | null) => {
      if (document.visibilityState !== "visible") live = null;
      if (hearing?.topic === live?.topic) return;
      hearing?.end();
      told = false;
      hearing = live
        ? { topic: live.topic, end: listen(live, () => void tick(), (yes) => {
            told = yes;
            void tick(); // connected: catch up. Lost: back to asking often
          }) }
        : null;
    };

    /** Sends this tab's changes. Not sent if the cart moved on meanwhile (409): pull() then combines the two. */
    const push = async (from: Agreed) => {
      const sent = plain(linesRef.current);
      const r = await put(sent, from.v);
      if (r.ok && !stop) agree((await r.json()).v, sent);
    };

    const pull = async (from: Agreed | null) => {
      const r = await fetch(`${url}&since=${from?.v ?? 0}`, { cache: "no-store" });
      if (stop) return;
      if (r.status === 404 && !member) {
        // The guest's cart expired, or they joined in another tab. What's in this tab starts a new one.
        forgetAgreed();
        clearGuest();
        return;
      }
      if (r.status === 401 && member) return recheck();
      if (!r.ok) throw new Error();
      const d: { v: number; lines: Line[]; events: CartEvent[]; live?: Live | null } = await r.json();
      if (stop) return;
      setFailed(false);
      hear(d.live);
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
    /** The guest just joined or signed in: their cart, with anything the team changed, becomes the member's. */
    const bringGuestCart = async (guestId: string) => {
      const guestUrl = `/api/val/cart?${guestWho(guestId)}`;
      let from = loadAgreed(guestWho(guestId));
      let sent = plain(linesRef.current);
      // First make sure the server has this tab's last changes, combined with any made by the team.
      for (let i = 0; (from ? !same(from.lines, sent) : sent.length > 0) && i < 4; i++) {
        const r = await fetch(guestUrl, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ lines: sent, base: from?.v ?? 0 }) });
        if (r.status === 404) break; // already joined, or expired: join says which
        if (r.ok) {
          from = { who: guestWho(guestId), v: (await r.json()).v, lines: sent };
          break;
        }
        if (r.status !== 409) throw new Error();
        const d: { v: number; lines: Line[] } = await r.json();
        sent = combine(from?.lines ?? [], sent, d.lines);
        from = { who: guestWho(guestId), v: d.v, lines: d.lines };
      }
      if (stop) return;
      const r = await fetch("/api/val/guests/join", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ guest: guestId }) });
      if (stop) return;
      if (r.ok) {
        const d: { v: number; lines: Line[] } = await r.json();
        show(combine(sent, linesRef.current, d.lines));
        agree(d.v, d.lines);
      } else if (r.status !== 404) throw new Error(); // try again on the next tick
      clearGuest();
    };

    // One request at a time, so an answer that's already out of date can't undo a newer change.
    const tick = async () => {
      if (busy) {
        again = true;
        return;
      }
      busy = true;
      window.clearTimeout(timer);
      try {
        const joining = member ? currentGuest() : null;
        if (joining) await bringGuestCart(joining.id);
        if (agreed.current && unsent()) await push(agreed.current);
        if (!stop) await pull(agreed.current);
      } catch {
        if (!stop && !agreed.current) setFailed(true); // never seen: once it has been, this tab's copy stands
      }
      busy = false;
      if (stop) return;
      timer = window.setTimeout(tick, again ? 0 : told || document.visibilityState !== "visible" ? CHECK_MS : POLL_MS);
      again = false;
    };

    agreed.current = loadAgreed(who); // after a reload: carry on from where this tab left off
    nudge.current = tick;
    // leaving the page: send what hasn't gone out yet
    const flush = () => {
      if (agreed.current && unsent()) put(linesRef.current, agreed.current.v).catch(() => {});
    };
    // back from another app (a phone call with the team, say): catch up now
    const onVisible = () => (document.visibilityState === "visible" ? void tick() : hear(null));
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVisible);
    tick();

    return () => {
      stop = true;
      hearing?.end();
      nudge.current = null;
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVisible);
      window.clearTimeout(timer);
    };
  }, [member, memberId, ready, loaded, who, recheck]);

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
    () => ({ lines, cartUnknown: failed && !lines.length, add, setQty, remove, cartOpen, setCartOpen, chatOpen, setChatOpen, notices, dismissNotice }),
    [lines, failed, add, setQty, remove, cartOpen, chatOpen, notices, dismissNotice],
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
