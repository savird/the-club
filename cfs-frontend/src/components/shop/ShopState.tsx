"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Line } from "@/components/cart";
import { listen, type Live } from "@/lib/changes";
import { clearGuest, currentGuest, ensureGuest, hasExpired, useGuest } from "@/lib/guest";
import { useSession } from "@/lib/session";
import { findProduct } from "@/lib/data";
import { mostOf } from "@/lib/stock";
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
type Agreed = {
  who: string;
  v: number;
  lines: Line[];
  /** Sent since, with no answer yet: it may or may not have arrived. */
  sent?: Line[];
};
const AGREED_KEY = "club-cart-agreed";
const saveAgreed = (a: Agreed) => {
  try {
    sessionStorage.setItem(AGREED_KEY, JSON.stringify(a));
  } catch {}
};
/** The last cart this tab had in common with the agent, whoever's it was. */
const lastAgreed = (): Agreed | null => {
  try {
    return JSON.parse(sessionStorage.getItem(AGREED_KEY) ?? "null") as Agreed | null;
  } catch {
    return null;
  }
};
const loadAgreed = (who: string): Agreed | null => {
  const a = lastAgreed();
  return a?.who === who ? a : null;
};
const forgetAgreed = () => {
  try {
    sessionStorage.removeItem(AGREED_KEY);
  } catch {}
};

/**
 * What the shopper did in this tab before it saw their saved cart, by product: how many they added, or the quantity
 * they set (0: removed). Applied once to the saved cart when it arrives, so nothing in it is lost. Kept for reloads,
 * with the member whose tab this is ("" for a guest), so one person's items never reach another's cart.
 */
type Done = Record<string, { add: number } | { set: number }>;
type Mine = { owner: string; done: Done };
const MINE_KEY = "club-cart-mine";
const saveMine = (m: Mine) => {
  try {
    sessionStorage.setItem(MINE_KEY, JSON.stringify(m));
  } catch {}
};
const saveLines = (ls: Line[]) => {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(plain(ls)));
  } catch {}
};
/** The most of a product this cart can have: no more than the store has left. */
const most = (id: string) => {
  const p = findProduct(id);
  return p ? mostOf(p) : LINE_MAX;
};
const LINE_MAX = 50; // the most of one product the agent takes in a cart

function applyDone(done: Done, saved: Line[]): Line[] {
  const had = (id: string) => saved.find((l) => l.id === id)?.qty ?? 0;
  return [...new Set([...saved.map((l) => l.id), ...Object.keys(done)])]
    .map((id) => {
      const d = done[id];
      return { id, qty: !d ? had(id) : "set" in d ? d.set : Math.max(had(id), Math.min(had(id) + d.add, LINE_MAX)) };
    })
    .filter((l) => l.qty > 0);
}

const guestWho = (id: string) => `guest=${encodeURIComponent(id)}`;
const guestId = (who: string) => decodeURIComponent(who.slice("guest=".length));

/** Two sets of changes to the same cart: lines this tab changed since `base` stay as they are here
 *  (including removed ones); every other line follows `theirs`. */
function combine(base: Line[], mine: Line[], theirs: Line[]): Line[] {
  const qty = (ls: Line[], id: string) => ls.find((l) => l.id === id)?.qty ?? 0;
  const ids = [...new Set([...theirs, ...mine].map((l) => l.id))];
  return ids
    .map((id) => ({ id, qty: qty(mine, id) !== qty(base, id) ? qty(mine, id) : qty(theirs, id) }))
    .filter((l) => l.qty > 0);
}

/** What this tab changed since `from`, applied to a different cart, which `from` has joined: how many more or fewer of
 *  each. If what was last sent to `from` got no answer, it counts as arrived when `theirs` has that many: never twice. */
function carry(from: Agreed, mine: Line[], theirs: Line[]): Line[] {
  const qty = (ls: Line[] | undefined, id: string) => ls?.find((l) => l.id === id)?.qty ?? 0;
  return [...new Set([...theirs, ...mine, ...from.lines].map((l) => l.id))]
    .map((id) => {
      const had = qty(theirs, id), sent = qty(from.sent, id), base = qty(from.lines, id);
      const more = qty(mine, id) - (sent > base && had >= sent ? sent : base);
      return { id, qty: more > 0 ? Math.max(had, Math.min(had + more, LINE_MAX)) : had + more };
    })
    .filter((l) => l.qty > 0);
}

export function ShopProvider({ children }: { children: ReactNode }) {
  const { member, ready, unreachable, memberId, recheck } = useSession();
  const guest = useGuest();
  const who = member && memberId ? `member=${encodeURIComponent(memberId)}` : !member && guest ? guestWho(guest.id) : "";
  const [lines, setLines] = useState<Line[]>(START);
  const linesRef = useRef(lines); // always the latest, and what's kept for a reload
  const mine = useRef<Mine>({ owner: "", done: {} });
  /** Every change to this tab's lines goes through here. Kept at once: a reload must never find half of a change. */
  const change = useCallback((next: Line[]) => {
    linesRef.current = next;
    saveLines(next);
    setLines(next);
  }, []);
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
      const saved = JSON.parse(sessionStorage.getItem(KEY) ?? "[]") as Line[];
      const was = JSON.parse(sessionStorage.getItem(MINE_KEY) ?? "null") as Mine | null;
      // without a note of its own, a tab that never saw a saved cart holds only what was added in it
      mine.current = was ?? {
        owner: decodeURIComponent(lastAgreed()?.who.match(/^member=(.*)/)?.[1] ?? ""),
        done: lastAgreed() ? {} : Object.fromEntries(saved.map((l) => [l.id, { add: l.qty }])),
      };
      if (saved.length) {
        linesRef.current = saved;
        setLines(saved);
      }
    } catch {}
    setLoaded(true);
  }, []);

  /*
   * Members share one cart with Val's text thread, the team and their other tabs and devices. Guests have
   * one too (so the team can help them on a call), made once there's something in it. The site
   * sends its own changes to the agent. For everyone else's it's told when to look (lib/changes.ts), or polls. `agreed` is the cart both sides
   * last had in common, so what this tab changed since (and hasn't sent) can be told apart from what
   * changed elsewhere: a removed item stays removed, and nobody else's change is overwritten.
   * A guest who joins or signs in takes their cart with them.
   */
  const agreed = useRef<Agreed | null>(null);
  const nudge = useRef<(() => void) | null>(null); // sends this tab's change without waiting for the next poll

  // Each member has their own cart. When a different member signs in (or someone signs out), also since this
  // tab was last open, its cart was someone else's: start empty. A guest who joins keeps their basket.
  useEffect(() => {
    if (!ready || !loaded) return;
    const owner = (member && memberId) || "";
    if (mine.current.owner === owner) return;
    if (mine.current.owner) {
      change([]);
      agreed.current = null;
      forgetAgreed();
      mine.current = { owner, done: {} };
    } else mine.current = { ...mine.current, owner };
    saveMine(mine.current);
  }, [ready, loaded, member, memberId, change]);

  useEffect(() => {
    if (!ready || !loaded || member || guest || !linesRef.current.length) return; // (as it is now: it may just have been emptied)
    const last = lastAgreed();
    if (!last?.who.startsWith("guest=") || hasExpired(guestId(last.who))) return void ensureGuest();
    // Another tab let this guest's cart go, so it's in an account now. Those lines must not start another one: see who
    // is signed in first, and if it's nobody, keep only what was changed here since.
    let stop = false;
    void (async () => {
      let now;
      while (!stop && (now = await recheck()) === undefined); // overtaken by another look: ask again
      if (stop || now !== null) return;
      const left = carry(last, linesRef.current, []);
      agreed.current = null;
      forgetAgreed();
      mine.current = { ...mine.current, done: Object.fromEntries(left.map((l) => [l.id, { add: l.qty }])) };
      saveMine(mine.current);
      change(left);
    })();
    return () => {
      stop = true;
    };
  }, [ready, loaded, member, guest, lines, recheck, change]);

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
      change(ls.map((l) => ({ ...l, fresh: !!added?.has(l.id) })));
    };
    const settled = () => {
      mine.current = { ...mine.current, done: {} };
      saveMine(mine.current);
    };
    /** This tab's cart is still this shopper's, but the one it was agreed with is gone: put all of it in the next. */
    const carryAll = () => {
      mine.current = { ...mine.current, done: Object.fromEntries(linesRef.current.map((l) => [l.id, { add: l.qty }])) };
      saveMine(mine.current);
      agreed.current = null;
      forgetAgreed();
    };
    /** This tab meets the saved cart `theirs`: that, with what was changed here since the last one it knew, or since it opened. */
    const meet = (from: Agreed | null, theirs: Line[]) => (from ? carry(from, linesRef.current, theirs) : applyDone(mine.current.done, theirs));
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
      const now = (a: Agreed) => {
        if (!stop) agreed.current = a;
        const kept = lastAgreed(); // also when this tab has moved on to another cart: that one has to know if this arrived
        if (kept?.who === who && kept.v === from.v) saveAgreed(a);
      };
      now({ ...from, sent });
      const r = await put(sent, from.v);
      if (r.ok) now({ who, v: (await r.json()).v, lines: sent });
      else if (r.status < 500) now(from);
    };

    const pull = async (from: Agreed | null) => {
      const r = await fetch(`${url}&since=${from?.v ?? 0}`, { cache: "no-store" });
      if (stop) return;
      if (r.status === 404 && !member) {
        // They joined in another tab, so it's in their account now; or it expired, and what's in this tab starts a new one.
        if ((await recheck()) !== null || stop) return;
        carryAll();
        clearGuest(guestId(who), true);
        return;
      }
      if (r.status === 401 && member) return void (await recheck());
      if (!r.ok) throw new Error();
      const d: { v: number; lines: Line[]; events: CartEvent[]; live?: Live | null } = await r.json();
      if (stop) return;
      setFailed(false);
      hear(d.live);
      if (!from) {
        // First time this tab meets this cart: it stays as it's saved, with only what was done in this tab applied.
        const last = lastAgreed();
        if (!member && last && hasExpired(guestId(last.who))) {
          if ((await recheck()) !== null || stop) return;
          carryAll();
        }
        show(meet(lastAgreed(), d.lines));
        agree(d.v, d.lines);
        settled();
        if (unsent()) again = true; // send it now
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
    /** The guest just joined or signed in: their cart, with anything the team changed, is added to the member's, once.
     *  Only lines this tab agreed with that guest's cart go into it first: anything else here may be the member's already. */
    const bringGuestCart = async (id: string) => {
      const last = agreed.current ? null : loadAgreed(guestWho(id));
      let from = last;
      const keep = (a: Agreed) => saveAgreed((from = a));
      for (let i = 0; from && !same(from.lines, linesRef.current) && i < 4; i++) {
        const before: Agreed = from, sent = plain(linesRef.current);
        keep({ ...before, sent });
        const r = await fetch(`/api/val/cart?${before.who}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ lines: sent, base: before.v }) });
        if (r.status === 404) {
          keep(before); // already joined, or expired: join says which
          break;
        }
        if (r.ok) keep({ who: before.who, v: (await r.json()).v, lines: sent });
        else if (r.status !== 409) throw new Error();
        else {
          const d: { v: number; lines: Line[] } = await r.json();
          if (stop) return;
          show(combine(before.lines, linesRef.current, d.lines));
          keep({ who: before.who, v: d.v, lines: d.lines });
        }
      }
      if (stop) return;
      const r = await fetch("/api/val/guests/join", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ guest: id }) });
      if (stop) return;
      if (r.ok) {
        const d: { v: number; lines: Line[] } = await r.json();
        if (stop) return;
        show(meet(agreed.current ?? lastAgreed(), d.lines)); // with what was changed here meanwhile
        agree(d.v, d.lines);
        settled();
      } else if (r.status !== 404) throw new Error(); // try again on the next tick
      else if (last) carryAll();
      clearGuest(id);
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
        if (agreed.current && unsent()) await push(agreed.current); // before joining, so this isn't mixed up with what joins
        if (joining && !stop) await bringGuestCart(joining.id);
        if (agreed.current && unsent() && !stop) await push(agreed.current);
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
    if (agreed.current) settled();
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
  }, [member, memberId, ready, loaded, who, recheck, change]);

  // send the site's own changes shortly after they're made (a cart that just came from the agent isn't a change)
  useEffect(() => {
    if (!agreed.current || same(agreed.current.lines, lines)) return;
    const t = window.setTimeout(() => nudge.current?.(), 250);
    return () => window.clearTimeout(t);
  }, [lines]);

  /** Notes what the shopper did, for a saved cart this tab hasn't seen yet. */
  const note = useCallback((id: string, d: { add: number } | { set: number }) => {
    if (agreed.current) return; // seen: what changed since is worked out from it
    const was = mine.current.done[id];
    const now = "set" in d || !was ? d : "set" in was ? { set: was.set + d.add } : { add: was.add + d.add };
    mine.current = { ...mine.current, done: { ...mine.current.done, [id]: now } };
    saveMine(mine.current);
  }, []);
  const add = useCallback((id: string, wanted = 1, openCart = true) => {
    const ls = linesRef.current;
    const qty = Math.min(wanted, most(id) - (ls.find((l) => l.id === id)?.qty ?? 0));
    if (qty <= 0) return void (openCart && setCartOpen(true)); // the cart already has all there is
    note(id, { add: qty });
    change(
      ls.some((l) => l.id === id)
        ? ls.map((l) => (l.id === id ? { ...l, qty: l.qty + qty, fresh: true } : { ...l, fresh: false }))
        : [...ls.map((l) => ({ ...l, fresh: false })), { id, qty, fresh: true }],
    );
    if (openCart) setCartOpen(true);
  }, [change, note]);
  const setQty = useCallback(
    (id: string, wanted: number) => {
      const had = linesRef.current.find((l) => l.id === id)?.qty ?? 0;
      const qty = wanted > had ? Math.min(wanted, Math.max(had, most(id))) : wanted; // fewer is always fine
      note(id, { set: qty });
      change(linesRef.current.map((l) => (l.id === id ? { ...l, qty, fresh: false } : l)));
    },
    [change, note],
  );
  const remove = useCallback(
    (id: string) => {
      note(id, { set: 0 });
      change(linesRef.current.filter((l) => l.id !== id));
    },
    [change, note],
  );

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
