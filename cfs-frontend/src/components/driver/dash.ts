import type { LatLng } from "@/lib/geo";
import { alertsNow, alertsOn, type Alerts } from "./alerts";
import { Failed, KEYS, call, firstName, haptics, placeOf, point, saved, stageOf, ticksFor, unpaid, unpaidBoard, type Board, type Driver, type Order, type Stage } from "./driver";
import { Position } from "./position";
import { LiveRoute } from "./route";

export type Shift = { minutes: number; deliveries: number; earned: number };
const visible = () => document.visibilityState === "visible";

/** The bags' ticks from before a reload. */
function savedTicks(): Record<string, string[]> {
  try {
    const t: unknown = JSON.parse(saved.get(KEYS.ticks) ?? "{}");
    return t && typeof t === "object" ? Object.fromEntries(Object.entries(t).filter(([, v]) => Array.isArray(v))) : {};
  } catch {
    return {};
  }
}

/**
 * The driver's shift: online or not, the board (offers, the active order, today's finished ones), the offer timer, the
 * driver's position while online, and each delivery step sent to the backend. It follows cfs-ios/ClubDriver/Dash.swift
 * step for step: change them together. Routes (one pickup for several orders) are only here, not in the iPhone app.
 */
export class Dash {
  static OFFER_S = 45;
  static POLL_MS = 2500;

  readonly position = new Position(() => {
    this.answered();
    this.emit();
  });
  readonly route = new LiveRoute(() => this.emit());

  askingLocation = false; // the explanation before the browser's question
  shift: Shift | null = null; // just ended
  gone = ""; // an order that left this driver without them doing it
  disconnected = false;
  chat: Order | null = null; // the order whose messages are open
  board: Board | null = null;
  online = false;
  since = Date.now();
  busy = false;
  toast = "";
  finished: Order | null = null;
  now = Date.now();
  alerts: Alerts = "none";

  private failures = 0;
  private sentAt = 0;
  private sending = false;
  private wantsOnline = false;
  private asked = false; // for the location, since the page opened
  private mine: Order | null = null; // the active order at the last refresh
  private routed: Order[] = []; // the orders on a route at the last refresh
  private routes = new Set<string>(); // routes the driver has been told about
  private ticks = savedTicks(); // what's been checked at the pickup, by order
  private unread: Record<string, number> = {};
  private settled = new Set<string>(); // orders this driver finished or gave back here
  private declined = new Set<string>();
  private near = ""; // the stop the "you're here" notice was shown for
  private offerShownAt: Record<string, number> = {};
  private toastTimer = 0;
  private lock: WakeLockSentinel | null = null;
  private locking = false;
  private stopped = true;
  private loop = 0; // a poll from before a stop doesn't carry on after it

  constructor(readonly driver: Driver, private expired: () => void) {
    const at = Number(saved.get(KEYS.online));
    if (at > 0) {
      this.online = true;
      this.since = at;
    }
  }

  // --- for React ---
  private version = 0;
  private listeners = new Set<() => void>();
  subscribe = (f: () => void) => {
    this.listeners.add(f);
    return () => void this.listeners.delete(f);
  };
  snapshot = () => this.version;
  private emit() {
    this.version++;
    this.listeners.forEach((f) => f());
  }
  set(change: Partial<Pick<Dash, "gone" | "shift" | "finished" | "chat">>) {
    Object.assign(this, change);
    this.emit();
  }

  get active() {
    return this.board?.active[0] ?? null;
  }
  /** The bags to pick up together, in stop order: the active order's route, less what's already in the car. */
  get pickup(): Order[] {
    const first = this.active;
    if (!first?.route || first.status === "out") return [];
    return this.board!.active.filter((o) => o.route?.id === first.route!.id && o.status !== "out").sort((a, b) => a.route!.n - b.route!.n);
  }
  /** Where the driver is with the active order. A bag added after they reached the pickup doesn't send them back out. */
  get stage(): Stage | null {
    const o = this.active;
    if (!o) return null;
    return this.pickup.some((b) => b.steps.at_store) ? "atStore" : stageOf(o);
  }
  get done() {
    return this.board?.done ?? [];
  }
  get earned() {
    return this.done.filter((o) => o.status === "delivered").reduce((s, o) => s + o.pay.total, 0);
  }
  get waiting() {
    return (this.board?.offers ?? []).filter((o) => !this.declined.has(o.id)).length;
  }
  get offer() {
    if (!this.online || this.active || this.finished) return null;
    return this.board?.offers.find((o) => !this.declined.has(o.id)) ?? null;
  }
  get secondsLeft() {
    const at = this.offer && this.offerShownAt[this.offer.id];
    return at ? Math.max(0, Dash.OFFER_S - Math.round((this.now - at) / 1000)) : Dash.OFFER_S;
  }
  get onlineMinutes() {
    return Math.max(0, Math.floor((this.now - this.since) / 60_000));
  }

  // --- loops ---

  start() {
    this.stopped = false;
    this.alerts = alertsNow();
    const loop = ++this.loop;
    void this.position.read().then(() => this.poll(loop));
    const ticks = window.setInterval(() => this.tick(), 1000);
    const look = () => {
      if (!visible()) return;
      this.position.resume();
      this.alerts = alertsNow();
      void this.refresh().then(() => this.follow());
    };
    document.addEventListener("visibilitychange", look);
    window.addEventListener("online", look);
    return () => {
      this.stopped = true;
      this.loop++;
      window.clearInterval(ticks);
      document.removeEventListener("visibilitychange", look);
      window.removeEventListener("online", look);
      this.position.stop();
      this.awake(false);
    };
  }

  private async poll(loop: number) {
    while (loop === this.loop) {
      await this.refresh();
      if (loop !== this.loop) return;
      this.follow();
      await new Promise((r) => setTimeout(r, Dash.POLL_MS));
    }
  }

  private tick() {
    this.now = Date.now();
    this.route.update(this.active, this.position.here);
    const o = this.offer;
    if (o) {
      if (!this.offerShownAt[o.id]) {
        // the 45 seconds start when the driver can see it, not while the phone is in another app
        if (visible()) {
          this.offerShownAt[o.id] = this.now;
          haptics.warning();
        }
      } else if (this.secondsLeft === 0) {
        this.declined.add(o.id);
        this.show("Offer expired.");
      }
    }
    this.emit();
  }

  async refresh() {
    try {
      const fresh = unpaidBoard(await call<Board>(`${encodeURIComponent(this.driver.id)}/board`));
      if (this.stopped || fresh.at < (this.board?.at ?? 0)) return; // an older answer that arrived late
      const first = !this.board;
      this.board = fresh;
      this.failures = 0;
      this.disconnected = false;
      this.keepTicks();
      this.noticeChanges(first);
      this.noticeMessages(first);
      // A delivery in progress means the driver is on shift, even on a new phone.
      if (this.active && !this.online) this.begin();
    } catch (e) {
      if (this.stopped) return;
      if (e instanceof Failed && e.status === 401) return this.expired();
      // Keep the last board; the next poll tries again. One miss is nothing; two in a row is a lost signal.
      if (++this.failures > 1) this.disconnected = true;
    }
    this.emit();
  }

  /** The team can assign, take back or cancel an order while the driver has it. They must hear about it. */
  private noticeChanges(first: boolean) {
    const old = this.mine, now = this.active, had = this.routed;
    this.mine = now;
    this.routed = this.board?.active.filter((o) => o.route) ?? [];
    // Sending the routes again gives them new ids; only bags the driver didn't have on one are news, and only once.
    const fresh = this.routed.find((o) => !had.some((b) => b.id === o.id) && !this.routes.has(o.route!.id));
    if (fresh) this.routes.add(fresh.route!.id);
    for (const o of this.routed) {
      if (!had.some((b) => b.id === o.id)) this.settled.delete(o.id); // given back once, and now on a route
    }
    if (first) {
      for (const o of this.routed) this.routes.add(o.route!.id);
      return;
    }
    // every bag on a route counts, not only the next stop's: it may already be in the car
    for (const o of old && !had.some((b) => b.id === old.id) ? [old, ...had] : had) {
      if (this.board?.active.some((a) => a.id === o.id) || this.settled.has(o.id)) continue;
      const done = this.done.find((d) => d.id === o.id);
      if (done?.status === "delivered") continue;
      const what = done?.status === "canceled" ? "was canceled" : "was taken off you by the team";
      const then = o.status === "out" ? " Bring the bag back to Val, sealed." : o.route ? " Leave its bag behind." : "";
      this.gone = `${this.gone ? `${this.gone} ` : ""}Order ${o.id} for ${o.customer} ${what}.${then}`;
      haptics.warning();
    }
    if (fresh) {
      const n = fresh.route!.of;
      this.show(`Your route is ready: ${n} ${n === 1 ? "stop" : "stops"}.`);
      haptics.warning();
    } else if (now && now.id !== old?.id && !now.route && !now.steps.accepted && !this.busy) {
      this.settled.delete(now.id);
      this.show(`The team gave you order ${now.id}.`);
      haptics.warning();
    }
  }

  // --- the bags of a route ---

  ticked = (o: Order, what: string) => this.ticks[o.id]?.includes(what) ?? false;
  checked = (o: Order) => ticksFor(o).every((t) => this.ticked(o, t));
  toggleTick(o: Order, what: string) {
    const had = this.ticks[o.id] ?? [];
    this.ticks = { ...this.ticks, [o.id]: had.includes(what) ? had.filter((x) => x !== what) : [...had, what] };
    saved.set(KEYS.ticks, JSON.stringify(this.ticks));
    this.emit();
  }
  /** Forgets the ticks of bags that are picked up, or aren't this driver's any more. */
  private keepTicks() {
    const keep = Object.entries(this.ticks).filter(([id]) => this.board?.active.some((o) => o.id === id && o.status !== "out"));
    if (keep.length === Object.keys(this.ticks).length) return;
    this.ticks = Object.fromEntries(keep);
    saved.set(KEYS.ticks, keep.length ? JSON.stringify(this.ticks) : null);
  }

  /** A member wrote about one of this driver's orders. */
  private noticeMessages(first: boolean) {
    for (const o of this.board?.active ?? []) {
      const n = o.unread ?? 0, had = this.unread[o.id] ?? 0;
      this.unread[o.id] = n;
      if (n <= had || (this.chat?.id === o.id && visible())) continue;
      if (!first) haptics.warning();
      this.show(`${firstName(o.customer)}: ${o.last_message ?? "New message"}`);
    }
    // the order is finished, or isn't this driver's any more
    if (this.chat && !this.board?.active.some((o) => o.id === this.chat?.id)) this.chat = null;
  }

  openChat(o: Order) {
    haptics.tap();
    this.set({ chat: o });
  }

  // --- location ---

  /** Keeps the location running while online, sends it to Val, and tells the driver when they reach a stop. */
  private follow() {
    if (!this.online || this.stopped) return;
    const p = this.position;
    if (p.access === "notAsked") {
      if (this.askingLocation || this.asked) return;
      // Some browsers ask again each time the page opens; the driver has read the explanation by then.
      if (saved.get(KEYS.asked)) this.askLocation();
      else this.askingLocation = true;
      return this.emit();
    }
    if (p.access === "denied") {
      // Mid-delivery the steps still work (with a notice); otherwise there's no going on without it.
      this.awake(!!this.active);
      if (this.board && !this.active) {
        this.end();
        this.show("You’re offline: location is turned off.");
      }
      return;
    }
    if (!p.running) void alertsOn(this.driver.id).then((a) => ((this.alerts = a), this.emit()));
    p.start(!!this.active);
    this.awake(!!this.active); // the screen stays on during a delivery
    this.noticeArrival();
    if (!p.here || this.sending || Date.now() - this.sentAt < (this.active ? 5000 : 30_000)) return;
    if (!visible() && !p.fresh(20)) return; // behind another app the browser stops telling: don't pass off an old spot as new
    this.sending = true;
    this.sentAt = Date.now();
    // A missed one doesn't matter: the next is seconds away.
    void call(`${encodeURIComponent(this.driver.id)}/location`, { lat: p.here[0], lng: p.here[1], accuracy: p.accuracy })
      .catch(() => null)
      .finally(() => (this.sending = false));
  }

  private awake(on: boolean) {
    if (!on) {
      void this.lock?.release().catch(() => null);
      this.lock = null;
    } else if ((!this.lock || this.lock.released) && !this.locking && visible() && "wakeLock" in navigator) {
      this.locking = true;
      navigator.wakeLock
        .request("screen")
        .then((l) => {
          this.lock = l;
          if (this.stopped || !this.active) this.awake(false);
        }, () => null)
        .finally(() => (this.locking = false));
    }
  }

  private get stop(): LatLng | null {
    const o = this.active;
    if (!o) return null;
    const s = this.stage;
    return s === "toStore" ? point(o.pickup.location) : s === "toCustomer" ? point(o.location) ?? this.route.member : null;
  }

  /** Miles still to go when the driver taps Arrived somewhere else (over a quarter mile away). Null when they're there,
   *  or when the position isn't known: the GPS never blocks a step, it only asks. */
  get milesAway() {
    const m = this.position.meters(this.stop);
    return m !== null && m > 400 ? m / 1609.34 : null;
  }

  private noticeArrival() {
    const o = this.active, m = this.position.meters(this.stop);
    if (!o || m === null || m >= 120) return;
    const s = this.stage, key = `${s === "toStore" && o.route ? o.route.id : o.id}-${s}`;
    if (this.near === key) return;
    this.near = key;
    this.show(s === "toStore" ? `You’re at ${placeOf(o)}. Tap Arrived.` : `You’re at ${o.customer}’s address. Tap Arrived.`);
    haptics.success();
  }

  /** Continue on the explanation: the browser asks, and going online carries on when the answer is yes. */
  askLocation() {
    this.askingLocation = false;
    this.asked = true;
    this.emit();
    void this.position.ask().then(() => {
      this.answered();
      this.emit();
    });
  }

  private answered() {
    if (this.position.access === "notAsked") return;
    this.askingLocation = false;
    if (!this.wantsOnline) return;
    this.wantsOnline = false;
    if (this.position.access === "allowed") this.begin();
  }

  // --- actions ---

  goOnline(on: boolean) {
    if (!on && this.active) {
      haptics.warning();
      return this.show("Finish your delivery before going offline.");
    }
    haptics.tap();
    if (!on) return this.end(true);
    if (this.position.access === "allowed") return this.begin();
    this.wantsOnline = true;
    // refused before: ask again, in case they've since allowed it
    if (this.position.access === "denied" || saved.get(KEYS.asked)) this.askLocation();
    else this.askingLocation = true;
    this.emit();
  }

  /** From the notice, when the browser wouldn't ask by itself: it needs a tap. */
  turnOnAlerts() {
    void alertsOn(this.driver.id).then((a) => ((this.alerts = a), this.emit()));
  }

  private begin() {
    this.since = this.now = Date.now();
    this.online = true;
    this.declined.clear();
    saved.set(KEYS.online, String(this.since));
    this.follow();
    this.emit();
  }

  private end(summary = false) {
    if (summary) {
      const done = this.done.filter((o) => o.status === "delivered" && (o.finished_at ?? 0) * 1000 >= this.since);
      this.shift = { minutes: this.onlineMinutes, deliveries: done.length, earned: done.reduce((s, o) => s + o.pay.total, 0) };
    }
    this.online = false;
    this.declined.clear();
    saved.set(KEYS.online, null);
    this.position.stop();
    this.awake(false);
    this.sentAt = 0;
    void call(`${encodeURIComponent(this.driver.id)}/offline`, {}).catch(() => null);
    this.emit();
  }

  decline(o: Order) {
    haptics.tap();
    this.declined.add(o.id);
    this.emit();
  }

  accept(o: Order) {
    return this.act(o, { action: "accept" }, "Order accepted. Head to Val.");
  }

  /** Sends one step. */
  async act(o: Order, body: { action: string; [k: string]: unknown }, ok?: string) {
    if (this.busy) return;
    this.busy = true;
    this.emit();
    try {
      const { order } = await call<{ order: Order }>(`${encodeURIComponent(this.driver.id)}/orders/${encodeURIComponent(o.id)}`, body);
      if (ok) this.show(ok);
      const a = body.action;
      if (a === "accept") this.settled.delete(o.id);
      if (a === "drop" || a === "delivered" || a === "undeliverable") this.settled.add(o.id);
      if (a === "drop") this.declined.add(o.id); // don't offer it straight back
      if (a === "accept" || a === "picked_up" || a === "delivered") haptics.success();
      else if (a === "undeliverable") haptics.warning();
      else haptics.tap();
      if (a === "delivered" || a === "undeliverable") this.finished = unpaid(order);
    } catch (e) {
      if (e instanceof Failed && e.status === 401) return this.expired();
      haptics.error();
      this.show(e instanceof Failed ? e.message : "That didn’t go through. Try again.");
      if (e instanceof Failed && e.status === 409) this.declined.add(o.id);
    } finally {
      if (!this.stopped) await this.refresh();
      this.busy = false;
      this.emit();
    }
  }

  /** One step for every bag on the pickup screen. Safe to send again: the backend skips what's already done. */
  async actRoute(action: "at_store" | "picked_up") {
    const bags = this.pickup;
    if (this.busy || !bags.length) return;
    this.busy = true;
    this.emit();
    const send = (a: typeof action, orders: Order[]) => call(`${encodeURIComponent(this.driver.id)}/route`, { action: a, orders: orders.map((o) => o.id) });
    try {
      // a bag the team added after the driver arrived
      const late = bags.filter((o) => !o.steps.at_store);
      if (action === "picked_up" && late.length) await send("at_store", late);
      await send(action, bags);
      if (action === "picked_up") {
        this.show(`${bags.length} ${bags.length === 1 ? "bag" : "bags"} picked up. First stop: ${bags[0].customer}`.replace(/\.?$/, "."));
        haptics.success();
      } else haptics.tap();
    } catch (e) {
      if (e instanceof Failed && e.status === 401) return this.expired();
      haptics.error();
      this.show(e instanceof Failed ? e.message : "That didn’t go through. Try again.");
    } finally {
      if (!this.stopped) await this.refresh();
      this.busy = false;
      this.emit();
    }
  }

  show(text: string) {
    this.toast = text;
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toast = "";
      this.emit();
    }, 3500);
    this.emit();
  }
}

