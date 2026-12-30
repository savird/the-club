"use client";

import { useEffect, useRef, useState } from "react";
import { Calendar, Check, ChevronRight, IdCard, MessageCircle, Package, Store, X } from "lucide-react";
import type { Dash } from "./dash";
import { MAPS, PROBLEMS, SEALED, cityOf, deliverBy, directions, firstName, haptics, itemsText, mapsApp, milesText, money, placeOf, point, stageOf, tickOf, type Item, type MapsApp, type Order } from "./driver";
import { Alert, Caps, CheckRow, Head, Hint, Line, NorthArrow, PinSpot, Primary, Sheet, Slide, Stats } from "./pieces";

// --- a new order ------------------------------------------------------------

/** A new order, with the pay up front and a ring that runs down. Accept or decline before it ends. */
export function Offer({ offer, dash }: { offer: Order; dash: Dash }) {
  const left = dash.secondsLeft, R = 24, C = 2 * Math.PI * R;
  const away = dash.position.meters(point(offer.pickup.location));
  const box = useRef<HTMLElement>(null);
  useEffect(() => box.current?.focus(), []);
  const row = "flex gap-3";
  return (
    <div className="absolute inset-0 z-30 flex items-end bg-black/45 [animation:d-fade_200ms_both]">
      <section ref={box} tabIndex={-1} role="dialog" aria-modal aria-label="New order" className="max-h-full w-full overflow-y-auto bg-[var(--color-canvas)] px-5 pt-5 pb-[max(12px,env(safe-area-inset-bottom))] outline-none">
        <div className="flex items-start justify-between">
          <div>
            <Caps size={10.5}>New order · {offer.id}</Caps>
            <p className="tnum mt-1 text-[44px] font-semibold">{money(offer.pay.total)}</p>
            <p className="mt-1 text-[13px] text-[var(--color-muted)]">Guaranteed, includes {money(offer.pay.tip)} tip</p>
          </div>
          <div className="relative grid size-[52px] place-items-center" role="timer" aria-label={`${left} seconds to accept`}>
            <svg viewBox="0 0 52 52" className="absolute inset-0 -rotate-90" fill="none" strokeWidth="4" aria-hidden>
              <circle cx="26" cy="26" r={R} stroke="var(--color-hairline-strong)" />
              <circle cx="26" cy="26" r={R} stroke="var(--color-copper)" strokeDasharray={C} strokeDashoffset={C * (1 - left / 45)} style={{ transition: "stroke-dashoffset 1s linear" }} />
            </svg>
            <span className="tnum text-[15px] font-semibold">{left}</span>
          </div>
        </div>
        <Stats className="mt-5" items={[["Distance", `${milesText(offer.miles)} mi`], ["Total time", `~${offer.minutes} min`], ["Deliver by", deliverBy(offer)]]} />
        <div className="mt-4 space-y-3">
          <div className={row}>
            <Store size={22} strokeWidth={1.7} className="shrink-0" />
            <div>
              <p className="text-[15px] font-medium">Pick up · Val{away === null ? "" : ` · ${milesText(away / 1609.34)} mi from you`}</p>
              <p className="mt-px text-[13px] text-[var(--color-muted)]">{offer.pickup.address}</p>
            </div>
          </div>
          <div className={row}>
            <span className="w-[22px] shrink-0 text-[var(--color-copper)]"><PinSpot size={22} /></span>
            <div>
              <p className="text-[15px] font-medium">Deliver · {offer.customer}{offer.address_label && ` (${offer.address_label})`}</p>
              <p className="mt-px text-[13px] text-[var(--color-muted)]">{cityOf(offer)}</p>
            </div>
          </div>
          <div className={`${row} items-center`}>
            <IdCard size={22} strokeWidth={1.7} className="shrink-0" />
            <p className="text-[13px] text-[var(--color-muted)]">{itemsText(offer)} · ID check at the door (21+)</p>
          </div>
        </div>
        <div className="mt-6 flex gap-3">
          <button type="button" className="d-btn d-outline !w-[124px] shrink-0" disabled={dash.busy} onClick={() => dash.decline(offer)}>Decline</button>
          <Primary disabled={dash.busy} onClick={() => void dash.accept(offer)}>{dash.busy ? "Accepting…" : "Accept"}</Primary>
        </div>
      </section>
    </div>
  );
}

// --- the order in progress --------------------------------------------------

/** Head to Val, check the bag, drive, then check ID at the door. */
export function Active({ order, dash }: { order: Order; dash: Dash }) {
  const stage = stageOf(order), busy = dash.busy;
  const [checked, setChecked] = useState<string[]>([]);
  const [sealed, setSealed] = useState(false);
  const [problem, setProblem] = useState(false);
  const [farAway, setFarAway] = useState<number | null>(null);
  const pickupDone = stage === "toCustomer" || stage === "atDoor";
  const n = dash.board?.active.length ?? 0;
  const eta = stage !== "toCustomer" ? null : dash.route.minutes(dash.now) ?? (order.steps.picked_up ? Math.max(1, Math.round(order.minutes - 4 - (dash.now / 1000 - order.steps.picked_up) / 60)) : null);

  /** Marks the stop reached, or asks first when the GPS says the driver is somewhere else. */
  const arrive = (sure: boolean) => {
    const away = dash.milesAway;
    if (!sure && away !== null) {
      haptics.warning();
      return setFarAway(away);
    }
    setFarAway(null);
    if (stage === "toStore") void dash.act(order, { action: "at_store" });
    else void dash.act(order, { action: "arrived" }, "Marked as arrived. Check the ID before you hand over the bag.");
  };

  return (
    <>
      <Steps pickupDone={pickupDone} />
      {order.route ? <p className="mb-3 text-[13px] text-[var(--color-muted)]">Stop {order.route.n} of {order.route.of}</p> : n > 1 && <p className="mb-3 text-[13px] text-[var(--color-muted)]">{n - 1} more {n === 2 ? "order" : "orders"} after this one</p>}
      {dash.board?.active.filter((o) => (o.id === order.id ? o.unread !== undefined : (o.unread ?? 0) > 0)).map((o) => <MessageRow key={o.id} order={o} onOpen={() => dash.openChat(o)} />)}

      {stage === "toStore" && (
        <>
          <Head icon={Store} kicker={`Order ${order.id} · for ${order.customer}`} title="Head to Val" sub={order.pickup.address} />
          <Directions location={order.pickup.location} address={order.pickup.address} />
          <Hint>Park in the driver bay and show your driver card at the pickup window.</Hint>
          <Primary className="mt-6" disabled={busy} onClick={() => arrive(false)}>{busy ? "One moment…" : "Arrived at Val"}</Primary>
          <button type="button" className="d-text mt-2" disabled={busy} onClick={() => void dash.act(order, { action: "drop" }, "Order unassigned. It goes back to the team.")}>
            Can’t make it? Unassign this order
          </button>
        </>
      )}

      {stage === "atStore" && (
        <>
          <Head icon={Package} kicker={`Order ${order.id}`} title={`Pick up for ${order.customer}`} sub={`${itemsText(order)}: check each one against the bag`} />
          <div className="mt-4">
            <Line />
            {order.items.map((i) => {
              const on = checked.includes(i.id);
              return (
                <div key={i.id}>
                  <ItemRow item={i} on={on} toggle={() => setChecked(on ? checked.filter((x) => x !== i.id) : [...checked, i.id])} />
                  <Line />
                </div>
              );
            })}
            <CheckRow on={sealed} toggle={() => setSealed(!sealed)}>Bag is sealed and goes in the locked compartment</CheckRow>
            <Line />
          </div>
          <Slide title="Slide to confirm pickup" busy={busy} disabled={checked.length < order.items.length || !sealed}
            onDone={() => void dash.act(order, { action: "picked_up" }, `Picked up. ${firstName(order.customer)} has been told you’re on the way.`)} />
        </>
      )}

      {stage === "toCustomer" && (
        <>
          <Head icon={PinSpot} tint="text-[var(--color-copper)]" kicker={`Deliver by ${deliverBy(order)}${eta === null ? "" : ` · about ${eta} min away`}`} title={`Deliver to ${order.customer}`} sub={order.address_line} />
          <Directions location={order.location} address={order.address_line} />
          <Hint icon={IdCard}>Hand to the member only. Check a valid ID at the door: 21+, name must match the order.</Hint>
          <Primary className="mt-6" disabled={busy} onClick={() => arrive(false)}>{busy ? "One moment…" : `Arrived at ${order.address_label || "the door"}`}</Primary>
        </>
      )}

      {stage === "atDoor" && (
        <div key={problem ? "problem" : "id"} className="d-step">
          {problem ? (
            <Problem busy={busy} onBack={() => setProblem(false)} onPick={(reason) => void dash.act(order, { action: "undeliverable", reason })} />
          ) : (
            <IdStep order={order} busy={busy} onProblem={() => (haptics.tap(), setProblem(true))} onDone={(id_check) => void dash.act(order, { action: "delivered", id_check })} />
          )}
        </div>
      )}

      {farAway !== null && (
        <Alert title="Not there yet?" text={`Your location is about ${milesText(farAway)} mi from ${stage === "toStore" ? "Val" : order.address_line}.`} yes="I’m here" no="Not yet" onYes={() => arrive(true)} onNo={() => setFarAway(null)} />
      )}
    </>
  );
}

/** Pick up, then deliver: which of the two the driver is on. */
function Steps({ pickupDone }: { pickupDone: boolean }) {
  return (
    <div className="mb-5 flex gap-2" role="img" aria-label={pickupDone ? "Step 2 of 2, deliver" : "Step 1 of 2, pick up"}>
      {["Pick up", "Deliver"].map((s, i) => {
        const on = (i === 0) !== pickupDone;
        return (
          <div key={s} className="flex-1">
            <div className={`mb-1.5 h-1 ${i === 0 && pickupDone ? "bg-[var(--color-ink)]" : on ? "bg-[var(--color-copper)]" : "bg-[var(--color-hairline-strong)]"}`} />
            <Caps className={on ? "text-[var(--color-ink)]" : "text-[var(--color-faint)]"}>{s}</Caps>
          </div>
        );
      })}
    </div>
  );
}

function ItemRow({ item: i, on, toggle }: { item: Item; on: boolean; toggle: () => void }) {
  return (
    <CheckRow on={on} toggle={toggle}>
      <span className="flex min-w-0 items-center gap-2.5">
        <span className="tnum w-[30px] shrink-0 font-semibold">{i.qty}×</span>
        <span className="min-w-0">
          <span className="block truncate">{i.name}</span>
          <span className="mt-px block truncate text-[12px] text-[var(--color-muted)]">{[i.brand, i.category].filter(Boolean).join(" · ")}</span>
        </span>
      </span>
    </CheckRow>
  );
}

/** One pickup for a whole route: where to go, every bag in stop order, then one slide for all of them. */
export function RoutePickup({ bags, dash }: { bags: Order[]; dash: Dash }) {
  const [farAway, setFarAway] = useState<number | null>(null);
  const { busy, stage } = dash, { pickup, route } = bags[0], place = placeOf(bags[0]);
  const count = `${bags.length} ${bags.length === 1 ? "bag" : "bags"}`;
  const ready = bags.filter(dash.checked).length;
  const arrive = (sure: boolean) => {
    const away = dash.milesAway;
    if (!sure && away !== null) {
      haptics.warning();
      return setFarAway(away);
    }
    setFarAway(null);
    void dash.actRoute("at_store");
  };
  return (
    <>
      <Steps pickupDone={false} />
      {bags.filter((o) => (o.unread ?? 0) > 0).map((o) => <MessageRow key={o.id} order={o} onOpen={() => dash.openChat(o)} />)}

      {stage === "toStore" ? (
        <>
          <Head icon={Store} kicker={`Your route · ${count}`} title={`Head to ${place}`} sub={pickup.address} />
          <Directions location={pickup.location} address={pickup.address} />
          <Hint>Park in the driver bay and show your driver card at the pickup window.</Hint>
          <Primary className="mt-6" disabled={busy} onClick={() => arrive(false)}>{busy ? "One moment…" : `Arrived at ${place}`}</Primary>
          <ul className="mt-6">
            {bags.map((o) => (
              <li key={o.id} className="border-t border-[var(--color-hairline)] py-3">
                <p className="text-[12px] text-[var(--color-muted)]">Bag {o.route!.n} of {o.route!.of}</p>
                <p className="mt-0.5 flex justify-between gap-3 text-[15px]"><span className="truncate font-medium">{o.customer}</span><span className="shrink-0 text-[var(--color-muted)]">{itemsText(o)}</span></p>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <>
          <Head icon={Package} kicker={`${place} · ${pickup.address}`} title={`Pick up ${count}`} sub="Check each item against its bag" />
          {bags.map((o) => (
            <section key={o.id} className="mt-7" aria-label={`Bag ${o.route!.n} of ${o.route!.of}, ${o.customer}`}>
              <div className="flex items-end justify-between gap-3 pb-3">
                <div className="min-w-0">
                  <Caps>Bag {o.route!.n} of {o.route!.of}</Caps>
                  <h3 className="mt-1 truncate text-[18px] font-medium">{o.customer}</h3>
                </div>
                <p className="shrink-0 text-[12px] text-[var(--color-muted)]">{dash.checked(o) ? "Ready" : `Order ${o.id}`}</p>
              </div>
              <Line />
              {o.items.map((i) => (
                <div key={i.id}>
                  <ItemRow item={i} on={dash.ticked(o, tickOf(i))} toggle={() => dash.toggleTick(o, tickOf(i))} />
                  <Line />
                </div>
              ))}
              <CheckRow on={dash.ticked(o, SEALED)} toggle={() => dash.toggleTick(o, SEALED)}>Bag is sealed and goes in the locked compartment</CheckRow>
              <Line />
            </section>
          ))}
          <p className="mt-6 text-center text-[13px] text-[var(--color-muted)]">{ready} of {count} ready</p>
          <Slide key={route!.id} title="Slide to confirm pickup" busy={busy} disabled={ready < bags.length} onDone={() => void dash.actRoute("picked_up")} />
        </>
      )}

      {farAway !== null && <Alert title="Not there yet?" text={`Your location is about ${milesText(farAway)} mi from ${place}.`} yes="I’m here" no="Not yet" onYes={() => arrive(true)} onNo={() => setFarAway(null)} />}
    </>
  );
}

function MessageRow({ order, onOpen }: { order: Order; onOpen: () => void }) {
  const n = order.unread ?? 0, who = firstName(order.customer);
  return (
    <button type="button" onClick={onOpen} aria-label={`Message ${who}${n ? `, ${n} new` : ""}`} className="mb-4 flex min-h-12 w-full items-center gap-2.5 bg-[var(--color-plate)] px-3.5 text-left">
      <MessageCircle size={19} strokeWidth={1.7} className={`shrink-0 ${n ? "fill-current text-[var(--color-copper)]" : "text-[var(--color-muted)]"}`} />
      <span className={`flex-1 truncate text-[15px] ${n ? "font-medium" : ""}`}>{n ? `${who}: ${order.last_message ?? "New message"}` : `Message ${who}`}</span>
      {n ? <span className="tnum grid h-[22px] min-w-[22px] place-items-center rounded-full bg-[var(--copper-fill)] px-1 text-[12px] font-semibold text-white">{n}</span> : <ChevronRight size={18} className="text-[var(--color-faint)]" />}
    </button>
  );
}

function Directions({ location, address }: { location: [number, number] | null; address: string }) {
  const [app, setApp] = useState<MapsApp>(MAPS[0]);
  useEffect(() => setApp(mapsApp()), []);
  return (
    <a href={directions(app, location, address)} target="_blank" rel="noreferrer" className="d-btn d-outline d-compact mt-4 !inline-flex">
      <NorthArrow size={17} /> Directions
    </a>
  );
}

// --- the ID check: valid ID, name matches, 21+ by the date of birth ---------

type Dob = { y: number; m: number; d: number }; // m from 1
const MONTHS = Array.from({ length: 12 }, (_, i) => new Date(2000, i, 1).toLocaleDateString("en-US", { month: "long" }));
const daysIn = (y: number, m: number) => new Date(y, m, 0).getDate();
function ageOf({ y, m, d }: Dob) {
  const t = new Date();
  const a = t.getFullYear() - y - (t.getMonth() + 1 < m || (t.getMonth() + 1 === m && t.getDate() < d) ? 1 : 0);
  return a >= 0 && a < 130 ? a : null;
}

function IdStep({ order, busy, onProblem, onDone }: { order: Order; busy: boolean; onProblem: () => void; onDone: (c: { valid_id: boolean; name_match: boolean; age_21: boolean; dob: string }) => void }) {
  const [validId, setValidId] = useState(false);
  const [nameMatch, setNameMatch] = useState(false);
  const [dob, setDob] = useState<Dob | null>(null);
  const [picking, setPicking] = useState(false);
  const age = dob && ageOf(dob);
  const old = age !== null && age >= 21;
  return (
    <>
      <Head icon={IdCard} kicker={`Order ${order.id} · ${itemsText(order)}`} title="Check ID" sub="Look at the ID in person before you hand over the bag." />
      <div className="mt-4 bg-[var(--color-plate)] px-4 py-3">
        <Caps>Name on the order</Caps>
        <p className="mt-0.5 text-[20px] font-medium">{order.customer_full}</p>
      </div>
      <div className="mt-4">
        <Caps>Date of birth on the ID</Caps>
        <button type="button" onClick={() => setPicking(true)} className="mt-1.5 flex w-full items-center justify-between border-b border-[var(--color-hairline-strong)] py-2.5 text-left text-[17px]">
          <span className={dob ? "" : "text-[var(--color-faint)]"}>{dob ? `${MONTHS[dob.m - 1]} ${dob.d}, ${dob.y}` : "Enter date of birth"}</span>
          <Calendar size={19} strokeWidth={1.7} className="text-[var(--color-muted)]" />
        </button>
        <p aria-live="polite" className={`mt-1.5 text-[13px] ${age === null ? "text-[var(--color-muted)]" : old ? "text-[var(--color-sage)]" : "text-[var(--color-clay)]"}`}>
          {age === null ? "Enter it to check the age." : old ? `${age} years old: OK` : `${age} years old: under 21. Don’t hand it over.`}
        </p>
      </div>
      <div className="mt-3">
        <Line />
        <CheckRow on={validId} toggle={() => setValidId(!validId)}>Valid government photo ID, not expired, photo matches</CheckRow>
        <Line />
        <CheckRow on={nameMatch} toggle={() => setNameMatch(!nameMatch)}>Name on the ID is {order.customer_full}</CheckRow>
        <Line />
      </div>
      <Slide title="Slide to complete delivery" busy={busy} disabled={!(validId && nameMatch && old)}
        onDone={() => dob && onDone({ valid_id: validId, name_match: nameMatch, age_21: old, dob: `${dob.y}-${String(dob.m).padStart(2, "0")}-${String(dob.d).padStart(2, "0")}` })} />
      <button type="button" className="d-text mt-2 text-[var(--color-clay)]" disabled={busy} onClick={onProblem}>Problem with this delivery</button>
      {picking && (
        <DobSheet
          first={dob}
          onClose={() => setPicking(false)}
          onPick={(d) => {
            setDob(d);
            setPicking(false);
            if ((ageOf(d) ?? 0) >= 21) haptics.tap();
            else haptics.warning();
          }}
        />
      )}
    </>
  );
}

function DobSheet({ first, onPick, onClose }: { first: Dob | null; onPick: (d: Dob) => void; onClose: () => void }) {
  const today = new Date(), thisYear = today.getFullYear();
  const [v, setV] = useState<Dob>(first ?? { y: thisYear - 30, m: today.getMonth() + 1, d: Math.min(today.getDate(), daysIn(thisYear - 30, today.getMonth() + 1)) });
  const set = (c: Partial<Dob>) =>
    setV((was) => {
      const n = { ...was, ...c };
      n.d = Math.min(n.d, daysIn(n.y, n.m));
      return new Date(n.y, n.m - 1, n.d) > today ? { y: thisYear, m: today.getMonth() + 1, d: today.getDate() } : n; // nobody is born tomorrow
    });
  return (
    <Sheet label="Date of birth" height="360px" onClose={onClose}>
        <div className="flex items-center justify-between p-4 text-[17px]">
          <button type="button" className="min-h-6 text-[var(--color-copper)]" onClick={onClose}>Cancel</button>
          <p className="text-[16px] font-semibold">Date of birth</p>
          <button type="button" className="min-h-6 font-semibold text-[var(--color-copper)]" onClick={() => onPick(v)}>Done</button>
        </div>
        <div className="relative mx-4 grid grid-cols-[1.6fr_0.8fr_1fr]">
          <div className="absolute inset-x-0 top-[90px] h-9 rounded-[18px] bg-[var(--color-ink)]/8" />
          <Wheel label="Month" items={MONTHS} at={v.m - 1} onAt={(i) => set({ m: i + 1 })} />
          <Wheel label="Day" items={Array.from({ length: daysIn(v.y, v.m) }, (_, i) => String(i + 1))} at={v.d - 1} onAt={(i) => set({ d: i + 1 })} />
          <Wheel label="Year" items={Array.from({ length: 121 }, (_, i) => String(thisYear - 120 + i))} at={v.y - thisYear + 120} onAt={(i) => set({ y: thisYear - 120 + i })} />
        </div>
    </Sheet>
  );
}

/** One column of the date wheel: scroll it, tap a row, or use the arrow keys. */
function Wheel({ label, items, at, onAt }: { label: string; items: string[]; at: number; onAt: (i: number) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const settle = useRef(0);
  const told = useRef(at);
  const tell = useRef(onAt);
  tell.current = onAt;
  const n = items.length;
  useEffect(() => {
    const el = box.current;
    // moved from outside (the 31st when the month has 30), not by this finger
    if (el && Math.round(el.scrollTop / 36) !== at) el.scrollTop = at * 36;
    told.current = at;
  }, [at, n]);
  useEffect(() => () => window.clearTimeout(settle.current), []);
  return (
    <div
      ref={box}
      className="d-wheel relative"
      role="spinbutton"
      tabIndex={0}
      aria-label={label}
      aria-valuenow={at + 1}
      aria-valuemin={1}
      aria-valuemax={n}
      aria-valuetext={items[at]}
      onKeyDown={(e) => {
        const by = { ArrowDown: 1, ArrowUp: -1, PageDown: 10, PageUp: -10 }[e.key];
        if (!by) return;
        e.preventDefault();
        onAt(Math.min(n - 1, Math.max(0, at + by)));
      }}
      onScroll={(e) => {
        const i = Math.min(n - 1, Math.max(0, Math.round(e.currentTarget.scrollTop / 36)));
        if (i !== told.current) {
          told.current = i;
          haptics.tick();
        }
        window.clearTimeout(settle.current);
        settle.current = window.setTimeout(() => tell.current(i), 90);
      }}
    >
      {items.map((t, i) => (
        <button key={t} type="button" tabIndex={-1} aria-hidden className={i === at ? "" : "text-[var(--color-muted)]"} onClick={() => box.current?.scrollTo({ top: i * 36, behavior: "smooth" })}>{t}</button>
      ))}
    </div>
  );
}

// --- can't hand it over, and done -------------------------------------------

function Problem({ busy, onBack, onPick }: { busy: boolean; onBack: () => void; onPick: (r: string) => void }) {
  const [reason, setReason] = useState("");
  return (
    <>
      <Head icon={X} tint="text-[var(--color-clay)]" kicker="Can’t hand it over" title="Return to Val" sub="Never leave the order unattended or with someone else. Bring it back sealed." />
      <div className="mt-4" role="radiogroup" aria-label="What happened">
        <Line />
        {PROBLEMS.map(([k, text]) => (
          <div key={k}>
            <button type="button" role="radio" aria-checked={reason === k} onClick={() => (haptics.tick(), setReason(k))} className="flex w-full items-center gap-3 py-3 text-left text-[15px]">
              <span className="grid size-[19px] place-items-center rounded-full border-[1.5px] border-[var(--color-ink)]">{reason === k && <span className="size-[11px] rounded-full bg-[var(--color-ink)]" />}</span>
              {text}
            </button>
            <Line />
          </div>
        ))}
      </div>
      <Slide title="Slide to return to Val" ink busy={busy} disabled={!reason} onDone={() => onPick(reason)} />
      <button type="button" className="d-text mt-2" disabled={busy} onClick={onBack}>Back to ID check</button>
    </>
  );
}

export function Finished({ order, onDone }: { order: Order; onDone: () => void }) {
  const ok = order.status === "delivered";
  const [paid, setPaid] = useState(0);
  useEffect(() => {
    if (!ok) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return setPaid(order.pay.total);
    let frame = 0;
    const from = performance.now() + 250;
    const step = (t: number) => {
      const k = Math.min(1, Math.max(0, (t - from) / 900));
      setPaid(order.pay.total * (1 - (1 - k) ** 2)); // the pay counts up to the total, like a till
      if (k < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [ok, order.pay.total]);
  return (
    <div className="flex flex-col items-center text-center">
      <span className={`grid size-14 place-items-center rounded-full text-white [animation:d-pop_500ms_cubic-bezier(0.34,1.56,0.64,1)_both] ${ok ? "bg-[var(--sage-fill)]" : "bg-[var(--clay-fill)]"}`} aria-hidden>
        {ok ? <Check size={30} strokeWidth={2.5} /> : <X size={30} strokeWidth={2.5} />}
      </span>
      <h2 className="display mt-4 text-[30px]">{ok ? "Delivery complete" : "Order returned"}</h2>
      {ok ? (
        <>
          <p className="tnum mt-2 text-[40px] font-semibold" role="img" aria-label={`Earned ${money(order.pay.total)}`}>+{money(paid)}</p>
          <p className="tnum mt-2 text-[13px] text-[var(--color-muted)]">{money(order.pay.base)} base · {money(order.pay.distance)} distance · {money(order.pay.tip)} tip</p>
          <p className="mt-4 text-[14px] text-[var(--color-muted)]">{order.id} delivered to {order.customer}. ID check saved to the trip report.</p>
        </>
      ) : (
        <p className="mt-3 text-[14px] text-[var(--color-muted)]">{order.problem?.text ?? "Couldn’t deliver"}. Bring {order.id} back to Val sealed. The team and the member have been told.</p>
      )}
      <Primary dark className="mt-8" onClick={() => (haptics.tap(), onDone())}>Back to dashing</Primary>
    </div>
  );
}
