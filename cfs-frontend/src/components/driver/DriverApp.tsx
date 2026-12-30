"use client";

/*
 * Val's driver app, in the browser. The usual delivery-app flow, on Val's real orders:
 *   go online -> an order is offered (pay, distance, deliver-by; accept or decline before the timer runs out)
 *   -> head to Val -> confirm the items and seal -> drive -> arrive -> check ID (21+, name matches)
 *   -> complete (or return it to Val if the ID fails).
 * It is the iPhone app (cfs-ios/ClubDriver) screen for screen, with the same sign-in, calls and words, so a change to
 * one belongs in the other. What a browser can't do: follow the driver behind a maps app (position.ts says more).
 */

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { BellRing, Check, Eye, EyeOff, LogOut, NavigationOff, Power, User, Wallet, WifiOff } from "lucide-react";
import { ChatSheet } from "./ChatSheet";
import { Dash } from "./dash";
import { Active, Finished, Offer, RoutePickup } from "./Delivery";
import { Failed, KEYS, MAPS, call, clock, firstName, haptics, initials, mapsApp, milesText, money, saved, type Driver, type MapsApp } from "./driver";
import { Alert, Caps, Line, LOOKS, LookButton, Mark, NorthArrow, Primary, Sheet, Stats, useLook, type Look } from "./pieces";
import { RouteMap } from "./RouteMap";

type LookProps = { look: Look; onLook: (l: Look) => void };

export function DriverApp() {
  const [auth, setAuth] = useState<"checking" | "out" | "in">("checking");
  const [me, setMe] = useState<{ driver: Driver; onfleet: boolean } | null>(null);
  const [notice, setNotice] = useState(""); // why they were signed out, when it wasn't their doing
  const [loadError, setLoadError] = useState("");
  const [look, onLook] = useLook();

  const forget = useCallback(() => {
    saved.set(KEYS.online, null);
    setMe(null);
    setAuth("out");
  }, []);
  const load = useCallback(async () => {
    try {
      const r = await call<{ drivers: Driver[]; onfleet?: boolean }>("roster");
      setLoadError("");
      if (!r.drivers[0]) return setAuth("out");
      setMe({ driver: r.drivers[0], onfleet: !!r.onfleet });
      setAuth("in");
    } catch (e) {
      if (e instanceof Failed && e.status === 401) return forget(); // whoever signs in next starts offline
      setLoadError(e instanceof Failed ? e.message : "");
      setAuth("out");
    }
  }, [forget]);
  useEffect(() => void load(), [load]);

  const signOut = async () => {
    if (me) await call(`${encodeURIComponent(me.driver.id)}/offline`, {}).catch(() => null); // while still signed in
    await call("login/out", {}).catch(() => null);
    forget();
  };
  /** The server no longer accepts this sign-in: disabled, a new password, or signed out elsewhere. */
  const expired = useCallback(() => {
    setNotice("You were signed out. Sign in again, or ask the Val team for help.");
    forget();
  }, [forget]);

  return (
    <div className="driver-app">
      <div className="d-phone">
        {auth === "checking" && (
          <div className="flex flex-1 flex-col items-center justify-center gap-7" role="status" aria-label="Opening Val Driver">
            <Mark size={56} />
            <span className="d-spin" />
          </div>
        )}
        {auth === "out" && <SignIn notice={notice} loadError={loadError} look={look} onLook={onLook} onIn={() => (setNotice(""), load())} />}
        {auth === "in" && me && <Main key={me.driver.id} {...me} look={look} onLook={onLook} onSignOut={signOut} onExpired={expired} />}
      </div>
    </div>
  );
}

/** The username and password Val's team gave them. */
function SignIn({ notice, loadError, onIn, look, onLook }: { notice: string; loadError: string; onIn: () => Promise<void> } & LookProps) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const second = useRef<HTMLInputElement>(null);
  useEffect(() => setUsername((u) => u || saved.get(KEYS.username) || ""), []);
  const name = username.trim();
  const field = "h-11 w-full min-w-0 flex-1 bg-transparent text-[17px] outline-none";
  return (
    <form
      className="flex-1 overflow-y-auto px-6 pt-[max(40px,env(safe-area-inset-top))] pb-10"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy || !name) return;
        if (!password) return second.current?.focus();
        setBusy(true);
        setError("");
        try {
          await call("login", { username: name, password });
          saved.set(KEYS.username, name); // never the password
          await onIn();
        } catch (err) {
          setError(err instanceof Failed ? err.message : "Couldn’t sign in. Try again.");
        }
        setBusy(false);
      }}
    >
      <div className="flex items-center justify-between">
        <Mark size={44} />
        <LookButton look={look} onLook={onLook} />
      </div>
      <div className="mt-10"><Caps>Val · Driver</Caps></div>
      <h1 className="display mt-2.5 text-[40px]">Ready to drive?</h1>
      <p className="mt-2.5 text-[16px] text-[var(--color-muted)]" role={notice ? "status" : undefined}>{notice || "Sign in with the username and password the Val team gave you."}</p>
      <div className="mt-10">
        <label htmlFor="d-user"><Caps size={12}>Username</Caps></label>
        <div className="mt-0.5 border-b border-[var(--color-hairline-strong)]">
          <input id="d-user" className={field} value={username} autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} enterKeyHint="next" onChange={(e) => (setUsername(e.target.value), setError(""))} />
        </div>
      </div>
      <div className="mt-5">
        <label htmlFor="d-pass"><Caps size={12}>Password</Caps></label>
        <div className="mt-0.5 flex border-b border-[var(--color-hairline-strong)]">
          <input id="d-pass" ref={second} className={field} value={password} type={shown ? "text" : "password"} autoComplete="current-password" autoCapitalize="none" autoCorrect="off" spellCheck={false} enterKeyHint="go"
            aria-describedby={error ? "d-error" : undefined} onChange={(e) => (setPassword(e.target.value), setError(""))} />
          <button type="button" className="grid size-11 place-items-center text-[var(--color-muted)]" aria-label={shown ? "Hide password" : "Show password"} onClick={() => setShown(!shown)}>
            {shown ? <EyeOff size={22} strokeWidth={1.8} /> : <Eye size={22} strokeWidth={1.8} />}
          </button>
        </div>
      </div>
      {error && <p id="d-error" role="alert" className="mt-5 text-[15px] text-[var(--color-clay)]">{error}</p>}
      <Primary dark submit className="mt-10" disabled={busy || !name || !password}>{busy ? "One moment…" : "Sign in"}</Primary>
      <p className="mt-5 text-[14px] text-[var(--color-muted)]">Forgot your password? The Val team can set a new one.</p>
      {loadError && <p className="mt-3 text-[14px] text-[var(--color-clay)]">{loadError}</p>}
    </form>
  );
}

// ---------------------------------------------------------------------------

const TABS = [["dash", "Dash", NorthArrow], ["earnings", "Earnings", Wallet], ["account", "Account", User]] as const;

function Main({ driver, onfleet, look, onLook, onSignOut, onExpired }: { driver: Driver; onfleet: boolean; onSignOut: () => Promise<void>; onExpired: () => void } & LookProps) {
  const [dash] = useState(() => new Dash(driver, onExpired));
  useSyncExternalStore(dash.subscribe, dash.snapshot, dash.snapshot);
  useEffect(() => dash.start(), [dash]);
  const [tab, setTab] = useState<(typeof TABS)[number][0]>("dash");
  const { active, offer, finished, online, position, pickup } = dash;

  // Which screen the sheet shows. When it changes, the new step slides in.
  const step = finished ? `finished-${finished.id}` : active ? `${pickup.length ? `route-${active.route!.id}` : active.id}-${dash.stage}` : online ? "looking" : "offline";
  return (
    <>
      <header className="relative z-20 flex items-center gap-2 border-b border-[var(--color-hairline)] bg-[var(--color-canvas)] pt-[max(4px,env(safe-area-inset-top))] pr-1.5 pb-1 pl-4">
        <Mark size={28} />
        <span className="ml-0.5 text-[13px] font-medium tracking-[2.3px]">DRIVER</span>
        <span className={`tnum mx-auto flex items-center gap-2 rounded-full px-3 py-[5px] text-[12px] font-medium whitespace-nowrap ${online ? "bg-[var(--sage-fill)] text-white" : "bg-[var(--color-plate)]"}`} data-status>
          <span className={`size-1.5 rounded-full ${online ? "bg-white" : "bg-[var(--color-muted)]"}`} />
          {online ? `Online · ${dash.onlineMinutes}m` : "Offline"}
        </span>
        <span className="tnum text-[14px] font-semibold" role="img" aria-label={`Earned today ${money(dash.earned)}`}>{money(dash.earned)}</span>
        <LookButton look={look} onLook={onLook} />
      </header>

      {dash.disconnected ? (
        <Notice icon={<WifiOff size={18} />}>No connection. This is the last update; trying again.</Notice>
      ) : online && position.access === "denied" ? (
        <Notice icon={<NavigationOff size={18} />} button="Try again" onClick={() => dash.askLocation()}>Location is off, so your route and arrival time are missing.</Notice>
      ) : position.access === "allowed" && !position.precise ? (
        <Notice icon={<NavigationOff size={18} />}>Turn on Precise Location for your browser to see your route.</Notice>
      ) : online && dash.alerts === "ask" ? (
        <Notice icon={<BellRing size={18} />} button="Turn on" onClick={() => dash.turnOnAlerts()}>Alerts are off, so you’ll miss orders while you’re in another app.</Notice>
      ) : null}

      <main className="relative flex min-h-0 flex-1 flex-col">
        {tab === "dash" && (
          <>
            <RouteMap dash={dash} />
            <section className="d-under">
              <div key={step} className="d-scroll" data-step={step}>
                <div className="d-step">
                  {finished ? (
                    <Finished order={finished} onDone={() => dash.set({ finished: null })} />
                  ) : pickup.length ? (
                    <RoutePickup bags={pickup} dash={dash} />
                  ) : active ? (
                    <Active order={active} dash={dash} />
                  ) : online ? (
                    <Looking dash={dash} />
                  ) : (
                    <Offline dash={dash} />
                  )}
                </div>
              </div>
            </section>
          </>
        )}
        {tab === "earnings" && <Earnings dash={dash} />}
        {tab === "account" && <Account dash={dash} onfleet={onfleet} look={look} onLook={onLook} onSignOut={onSignOut} />}
        <p role="status" className={`absolute inset-x-4 top-3 z-20 bg-[var(--color-ink)] px-4 py-3 text-[14px] text-[var(--color-canvas)] shadow-[0_4px_20px_rgb(0_0_0/0.2)] ${dash.toast ? "[animation:d-down_250ms_ease-out_both]" : "hidden"}`} data-toast>{dash.toast}</p>
      </main>

      <nav className="z-20 flex border-t border-[var(--color-hairline)] bg-[var(--color-canvas)] pb-[env(safe-area-inset-bottom)]" aria-label="Val Driver">
        {TABS.map(([k, text, I]) => (
          <button key={k} type="button" aria-current={tab === k ? "page" : undefined} onClick={() => (tab !== k && haptics.tick(), setTab(k))}
            className={`flex min-h-[52px] flex-1 flex-col items-center justify-center gap-1 ${tab === k ? "text-[var(--color-ink)]" : "text-[var(--color-faint)]"}`}>
            <I size={23} strokeWidth={1.7} />
            <span className="text-[11px] font-medium tracking-[0.7px] uppercase">{text}</span>
          </button>
        ))}
      </nav>

      {tab === "dash" && offer && <Offer key={offer.id} offer={offer} dash={dash} />}
      {dash.chat && <ChatSheet key={dash.chat.id} order={dash.chat} driver={driver.id} onClose={() => dash.set({ chat: null })} />}
      {dash.shift && <ShiftEnded dash={dash} />}
      {dash.askingLocation && <LocationIntro onContinue={() => dash.askLocation()} />}
      {dash.gone && <Alert title="Order changed" text={dash.gone} yes="OK" onYes={() => dash.set({ gone: "" })} />}
    </>
  );
}

/** Something the driver should fix, above the step they're on. */
function Notice({ icon, children, button, onClick }: { icon: ReactNode; children: ReactNode; button?: string; onClick?: () => void }) {
  return (
    <div role="status" className={`z-10 flex items-center gap-3 bg-[var(--clay-fill)] px-4 text-[13.5px] text-white ${button ? "py-0.5" : "py-2.5"}`}>
      <span className="shrink-0">{icon}</span>
      <p className="flex-1">{children}</p>
      {button && <button type="button" className="min-h-11 shrink-0 font-semibold underline" onClick={onClick}>{button}</button>}
    </div>
  );
}

function Looking({ dash }: { dash: Dash }) {
  return (
    <>
      <div className="flex items-center gap-4">
        <span className="d-pulse relative size-3 shrink-0 rounded-full bg-[var(--color-sage)]" aria-hidden />
        <div>
          <p className="text-[18px] font-medium">Looking for orders</p>
          <p className="mt-0.5 text-[14px] text-[var(--color-muted)]">{dash.waiting > 0 ? "New offer coming up…" : "Stay near Val. Orders come in as members check out."}</p>
        </div>
      </div>
      <button type="button" className="d-btn d-outline mt-6" onClick={() => dash.goOnline(false)}><Power size={18} strokeWidth={2} /> Go offline</button>
    </>
  );
}

function Offline({ dash }: { dash: Dash }) {
  const n = dash.board?.offers.length ?? 0, denied = dash.position.access === "denied";
  return (
    <>
      <h1 className="display text-[30px]">Hi {firstName(dash.driver.name)}.</h1>
      <p className="mt-2 text-[15px] text-[var(--color-muted)]">You’re offline. Go online to get delivery offers from Val.{n > 0 && ` ${n} ${n === 1 ? "order is" : "orders are"} waiting now.`}</p>
      {denied && <p className="mt-4 text-[14px] text-[var(--color-clay)]">Going online needs your location. In your browser’s settings for this site, allow Location, then try again.</p>}
      <Primary className="mt-6" onClick={() => dash.goOnline(true)}>{denied ? "Try again" : "Go online"}</Primary>
    </>
  );
}

/** Before the browser's own question: what the location is for. Continue always leads to that question. */
function LocationIntro({ onContinue }: { onContinue: () => void }) {
  const box = useRef<HTMLElement>(null);
  useEffect(() => box.current?.focus(), []);
  return (
    <section ref={box} tabIndex={-1} role="dialog" aria-modal aria-labelledby="d-where" className="absolute inset-0 z-50 flex flex-col overflow-y-auto bg-[var(--color-canvas)] px-6 pt-[max(36px,env(safe-area-inset-top))] pb-[max(16px,env(safe-area-inset-bottom))] outline-none [animation:d-up_380ms_cubic-bezier(0.22,1,0.36,1)_both]">
      <svg width="30" height="30" viewBox="0 0 24 24" className="shrink-0 fill-[var(--color-copper)]" aria-hidden><path d="M22 2 14.500 22l-3.300-9.200L2 9.500Z" /></svg>
      <h1 id="d-where" className="display mt-4 text-[32px]">Your location, while you drive</h1>
      <ul className="mt-5 space-y-3.5">
        {["Shows your route and arrival time to Val and to the member.", "Tells the member how many minutes away you are. They don’t see your location.", "Pauses while you’re in a maps app, and carries on when you come back here. It stops when you go offline."].map((t) => (
          <li key={t} className="flex gap-3 text-[16px]"><Check size={16} strokeWidth={2.6} className="mt-[3px] shrink-0 text-[var(--color-sage)]" />{t}</li>
        ))}
      </ul>
      <p className="mt-auto pt-6 text-[14px] text-[var(--color-muted)]">When your browser asks, choose Allow.</p>
      <Primary className="mt-3" onClick={onContinue}>Continue</Primary>
    </section>
  );
}

/** The shift that just ended. */
function ShiftEnded({ dash }: { dash: Dash }) {
  const s = dash.shift!, close = () => dash.set({ shift: null });
  return (
    <Sheet label="Shift ended" height="max(50%, 340px)" onClose={close}>
      <div className="flex flex-1 flex-col px-6 pt-4 pb-[max(16px,env(safe-area-inset-bottom))]">
        <Caps>Shift ended</Caps>
        <p className="display tnum mt-2 text-[52px]">{money(s.earned)}</p>
        <div className="mt-5">
          <Line />
          <Row k="Time online" v={s.minutes >= 60 ? `${Math.floor(s.minutes / 60)} h ${s.minutes % 60} min` : `${s.minutes} min`} />
          <Row k="Deliveries" v={String(s.deliveries)} />
        </div>
        <Primary dark className="mt-auto" onClick={close}>Done</Primary>
      </div>
    </Sheet>
  );
}

function Row({ k, v }: { k: string; v: ReactNode }) {
  return (
    <>
      <div className="tnum flex justify-between gap-4 py-3 text-[15px]">
        <span className="text-[var(--color-muted)]">{k}</span>
        <span className="text-right font-medium">{v}</span>
      </div>
      <Line />
    </>
  );
}

// ---------------------------------------------------------------------------

function Earnings({ dash }: { dash: Dash }) {
  const done = dash.done, delivered = done.filter((o) => o.status === "delivered");
  const sum = (k: "base" | "distance" | "tip") => money(delivered.reduce((s, o) => s + o.pay[k], 0));
  const week = dash.board?.week ?? [], top = Math.max(1, ...week.map((d) => d.total)), n = week.reduce((s, d) => s + d.deliveries, 0);
  return (
    <div className="flex-1 overflow-y-auto px-5 py-8">
      <Caps>Today</Caps>
      <p className="display tnum mt-2 text-[52px]">{money(dash.earned)}</p>
      <p className="mt-2 text-[14px] text-[var(--color-muted)]">{delivered.length} {delivered.length === 1 ? "delivery" : "deliveries"}{done.length > delivered.length && ` · ${done.length - delivered.length} not delivered`}</p>
      <Stats className="mt-6" items={[["Base pay", sum("base")], ["Distance", sum("distance")], ["Tips", sum("tip")]]} />
      {week.length > 0 && (
        <div className="tnum mt-8">
          <Caps size={13} className="text-[var(--color-ink)]">Last 7 days</Caps>
          <p className="mt-2 text-[15px] font-medium">{money(week.reduce((s, d) => s + d.total, 0))} · {n} {n === 1 ? "delivery" : "deliveries"}</p>
          <div className="mt-3 flex h-28 items-end gap-2 text-center text-[11px] text-[var(--color-muted)]">
            {week.map((d) => {
              const day = new Date(`${d.day}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
              return (
                <div key={d.day} className="flex-1" role="img" aria-label={`${day}: ${money(d.total)}, ${d.deliveries} deliveries`}>
                  <p>{d.total > 0 ? `$${Math.round(d.total)}` : "\u00a0"}</p>
                  <div className={`my-1.5 ${d.total > 0 ? "bg-[var(--color-copper)]" : "bg-[var(--color-hairline-strong)]"}`} style={{ height: Math.max(2, (72 * d.total) / top) }} />
                  <p>{day}</p>
                </div>
              );
            })}
          </div>
        </div>
      )}
      <div className="mt-8"><Caps size={13} className="text-[var(--color-ink)]">Deliveries today</Caps></div>
      {done.length === 0 ? (
        <p className="mt-3 text-[14px] text-[var(--color-muted)]">Nothing yet today. Go online on the Dash tab to get offers.</p>
      ) : (
        <div className="tnum mt-2">
          {done.map((o) => (
            <div key={o.id}>
              <div className="flex items-center justify-between gap-3 py-3.5">
                <div>
                  <p className="text-[15px] font-medium">{o.customer}{o.address_label && ` · ${o.address_label}`}</p>
                  <p className="mt-0.5 text-[12.5px] text-[var(--color-muted)]">{[o.id, o.finished_at && clock(o.finished_at), `${milesText(o.miles)} mi`].filter(Boolean).join(" · ")}</p>
                </div>
                {o.status === "delivered" ? <p className="text-[15px] font-semibold">{money(o.pay.total)}</p> : <p className="text-[12px] font-medium text-[var(--color-clay)]">{o.problem ? "Returned" : "Canceled"}</p>}
              </div>
              <Line />
            </div>
          ))}
        </div>
      )}
      <p className="mt-8 text-[12px] text-[var(--color-faint)]">Demo pay: {money(5.5)} base + {money(0.65)} per mile + the member’s whole tip.</p>
    </div>
  );
}

const ALERTS = { on: "On", ask: "Off", blocked: "Blocked in browser settings", install: "Add this page to your Home Screen", none: "Not in this browser" };

function Account({ dash, onfleet, look, onLook, onSignOut }: { dash: Dash; onfleet: boolean; onSignOut: () => Promise<void> } & LookProps) {
  const { driver, position } = dash, busy = !!dash.active;
  const [maps, setMaps] = useState<MapsApp>(MAPS[0]);
  const [leaving, setLeaving] = useState(false);
  useEffect(() => setMaps(mapsApp()), []);
  return (
    <div className="flex-1 overflow-y-auto px-5 py-8">
      <div className="flex items-center gap-4">
        <span className="grid size-[60px] shrink-0 place-items-center rounded-full bg-[var(--color-ink)] text-[21.6px] font-medium text-[var(--color-canvas)]" aria-hidden>{initials(driver.name)}</span>
        <div>
          <h1 className="display text-[26px]">{driver.name}</h1>
          <p className="mt-0.5 text-[13px] text-[var(--color-muted)]">Val delivery agent</p>
        </div>
      </div>
      <div className="mt-8">
        <Line />
        <div className="py-3">
          <p className="text-[15px] text-[var(--color-muted)]">Light or dark</p>
          <div className="mt-2.5 flex rounded-full bg-[var(--color-ink)]/8 p-0.5" role="radiogroup" aria-label="Light or dark">
            {LOOKS.map(([k, text]) => (
              <button key={k} type="button" role="radio" aria-checked={look === k} onClick={() => (haptics.tick(), onLook(k))} className={`h-7 flex-1 rounded-full text-[13px] font-medium ${look === k ? "bg-[var(--d-group)] shadow-[0_1px_4px_rgb(0_0_0/0.12)]" : ""}`}>{text}</button>
            ))}
          </div>
          {look === "system" && <p className="mt-2.5 text-[13px] text-[var(--color-muted)]">Follows this phone’s setting.</p>}
        </div>
        <Line />
        <Row k="Vehicle" v={driver.vehicle || "—"} />
        <Row k="Plate" v={driver.plate || "—"} />
        <div className="flex items-center justify-between py-[5px] text-[15px]">
          <label htmlFor="d-maps" className="text-[var(--color-muted)]">Directions open in</label>
          <select id="d-maps" value={maps} onChange={(e) => (saved.set(KEYS.maps, e.target.value), setMaps(e.target.value as MapsApp))} className="h-[34px] bg-[var(--color-canvas)] text-right text-[16px] text-[var(--color-copper)]">
            {MAPS.map((m) => <option key={m}>{m}</option>)}
          </select>
        </div>
        <Line />
        <Row k="Location" v={position.access !== "allowed" ? "Off" : position.precise ? "While this page is open" : "Approximate only"} />
        <Row k="Alerts" v={ALERTS[dash.alerts]} />
        <Row k="Dispatch" v={onfleet ? "Onfleet connected" : "Val board (demo)"} />
        <Row k="Server" v={window.location.host} />
      </div>
      {busy && <p className="mt-6 text-center text-[13px] text-[var(--color-muted)]">Finish your delivery before you sign out.</p>}
      {/* Mid-delivery, signing out would leave the member waiting with no one following the order. */}
      <button type="button" className="d-text mt-5" disabled={busy || leaving} onClick={() => (setLeaving(true), void onSignOut())}><LogOut size={17} strokeWidth={1.8} /> Sign out</button>
      <p className="mt-6 text-center text-[11px] text-[var(--color-faint)]">Version 1.1</p>
    </div>
  );
}
