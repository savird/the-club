"use client";

import { useEffect, useRef, useState } from "react";
import type { LayerGroup, Map as LeafletMap, TileLayer } from "leaflet";
import "leaflet/dist/leaflet.css";
import { MapPin, TriangleAlert } from "lucide-react";
import { byId } from "@/lib/data";
import { CLUB_AT, type LatLng } from "@/lib/geo";
import { useAdmin } from "./data";
import { Empty, PageHeader, Pill } from "./ui";

type Point = [number, number] | null; // [longitude, latitude], as the backend sends it
type Stop = { id: string; customer: string; address: string; location: Point; units: number; at: number; between: [number, number]; sent: boolean; driver: string | null };
type Trip = { driver: { id: string; name: string }; miles: number; done_at: number | null; late: boolean; stops: Stop[] };
type Plan = { start: { name: string; address: string; location: Point }; leave_at: number; window: [number, number] | null; routes: Trip[] };
type Split = { driver: string; orders: string[] }[];
type Sent = { texted: number; problems: string[] };

const MAX_DRIVERS = 2;
/** The two routes' looks. They differ in shape as well as color, so they can be told apart without color. */
const LOOKS = [
  { bg: "var(--color-copper)", fg: "#fff", radius: "50%" },
  { bg: "var(--color-ink)", fg: "var(--color-canvas)", radius: "0" },
];

const clock = (unix: number) => new Date(unix * 1000).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/Phoenix" });
/** "11:10 – 11:40 AM", or "11:45 AM – 12:15 PM" */
function range([from, to]: [number, number]) {
  const a = clock(from), b = clock(to);
  return `${a.slice(-2) === b.slice(-2) ? a.slice(0, -3) : a} – ${b}`;
}
const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const splitOf = (routes: Trip[]): Split => routes.map((r) => ({ driver: r.driver.id, orders: r.stops.map((s) => s.id) }));

async function post<T>(step: "plan" | "send", body: unknown): Promise<{ d: T } | { error: string }> {
  const r = await fetch(`/api/admin/routes/${step}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
  const d = await r?.json().catch(() => null);
  if (r?.ok && Array.isArray(d?.routes)) return { d };
  const why = typeof d?.message === "string" ? d.message : "";
  // no answer to a send doesn't mean nothing was sent
  return { error: why || (step === "send" ? "No answer came back, so the routes may or may not have been sent. Make routes again to see which stops are marked Sent." : "Couldn’t make the routes. Try again.") };
}

/** Today's orders split between one or two drivers: make the routes, check them on the map, then send them. */
export function Routes() {
  const { data, reload } = useAdmin();
  const [picked, setPicked] = useState<string[] | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [known, setKnown] = useState<string[]>([]); // the waiting orders when the routes were made
  const [text, setText] = useState(true);
  const [busy, setBusy] = useState<"" | "plan" | "send">("");
  const [error, setError] = useState("");
  const [sent, setSent] = useState<Sent | null>(null);
  const news = useRef<HTMLDivElement>(null);
  // Send and Move can be far down the page: bring what came of them into view.
  useEffect(() => {
    if (!busy && (sent || error)) news.current?.scrollIntoView({ block: "nearest" });
  }, [busy, sent, error]);
  if (!data) return null;

  const drivers = data.drivers;
  // Two drivers on the team: both, until someone says otherwise.
  const chosen = (picked ?? (drivers.length <= MAX_DRIVERS ? drivers.map((d) => d.id) : [])).filter((id) => drivers.some((d) => d.id === id));
  const waiting = data.orders.filter((o) => o.status === "confirmed" || o.status === "packed").map((o) => o.id);
  const planned = plan?.routes.flatMap((r) => r.stops) ?? [];
  const added = plan ? waiting.filter((id) => !known.includes(id) && !planned.some((s) => s.id === id)) : [];
  const gone = planned.filter((s) => data.orders.some((o) => o.id === s.id) && !waiting.includes(s.id));
  const unsent = plan?.routes.some((r) => r.stops.some((s) => !s.sent || s.driver !== r.driver.id));

  const make = async (routes?: Split) => {
    setBusy("plan");
    setError("");
    setSent(null);
    const r = await post<Plan>("plan", { drivers: routes?.map((x) => x.driver) ?? chosen, ...(routes && { routes }) });
    if ("error" in r) setError(r.error);
    else {
      setPlan(r.d);
      if (!routes) setKnown(waiting);
    }
    setBusy("");
  };
  const move = (stop: string, to: string) =>
    make(splitOf(plan!.routes).map((r) => ({ ...r, orders: r.driver === to ? [...r.orders, stop] : r.orders.filter((id) => id !== stop) })));
  const send = async () => {
    const who = plan!.routes.filter((r) => r.stops.length).map((r) => `${r.driver.name}: ${count(r.stops.length, "stop")}`).join("\n");
    if (!confirm(`Send these routes?\n\n${who}\n\n${text ? "Val will text members their delivery time." : "Members won’t be texted."}`)) return;
    setBusy("send");
    setError("");
    setSent(null);
    const routes = splitOf(plan!.routes);
    const r = await post<Sent>("send", { routes, text });
    if ("error" in r) setError(r.error);
    else {
      setSent(r.d);
      await reload();
      // The answer has the routes as they were before sending. Ask again for what is marked Sent now.
      const now = await post<Plan>("plan", { drivers: routes.map((x) => x.driver), routes });
      if ("error" in now) setError(`The routes were sent, but this list may be out of date. ${now.error}`);
      else setPlan(now.d);
    }
    setBusy("");
  };

  return (
    <>
      <PageHeader title="Routes" sub="Split today’s orders between drivers, check both routes, then send them. Orders already picked up aren’t included." />

      <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-5">
        <fieldset disabled={!!busy} className="min-w-0">
          <legend className="field-label">Drivers (one or two)</legend>
          {drivers.length === 0 ? (
            <p className="text-[14px] text-[var(--color-muted)]">No drivers yet. Add one under Drivers.</p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {drivers.map((d) => {
                const on = chosen.includes(d.id);
                return (
                  <button
                    key={d.id}
                    type="button"
                    aria-pressed={on}
                    disabled={!on && chosen.length === MAX_DRIVERS}
                    onClick={() => {
                      setPicked(on ? chosen.filter((x) => x !== d.id) : [...chosen, d.id]);
                      setPlan(null); // the routes were for the drivers picked before
                      setSent(null);
                      setError("");
                    }}
                    className={`min-h-11 border px-3.5 py-2 text-[14px] transition-colors disabled:opacity-45 ${on ? "border-[var(--color-ink)] bg-[var(--color-ink)] text-[var(--color-canvas)]" : "border-[var(--color-hairline-strong)] text-[var(--color-muted)]"}`}
                  >
                    {d.name}
                  </button>
                );
              })}
            </div>
          )}
        </fieldset>
        <button className={`btn btn-lg w-full sm:w-auto ${plan ? "btn-outline" : "btn-primary"}`} disabled={!!busy || !chosen.length} onClick={() => make()}>
          {busy === "plan" ? "Working it out…" : plan ? "Make routes again" : "Make routes"}
        </button>
      </div>

      <div ref={news} className="scroll-mt-32">
        {error && <Warning alert className="mt-6">{error}</Warning>}
        {sent && busy !== "send" && (
          <div role="status" className="mt-6 border border-[var(--color-hairline-strong)] bg-[var(--color-raised)] px-4 py-3 text-[14px]">
            <p className="font-medium">{sent.problems.length ? "Sent, with problems" : "Routes sent"}</p>
            <p className="mt-1 text-[var(--color-muted)]">
              {plan?.routes.map((r) => `${r.driver.name}: ${count(r.stops.filter((s) => s.sent && s.driver === r.driver.id).length, "stop")} · `)}
              {sent.texted ? `${count(sent.texted, "member")} texted` : "No members texted"}
            </p>
            {sent.problems.length > 0 && (
              <ul className="mt-2 list-disc space-y-1 pl-5 text-[var(--color-clay)]">
                {sent.problems.map((p, i) => <li key={i}>{p}</li>)}
              </ul>
            )}
          </div>
        )}
      </div>
      {(added.length > 0 || gone.length > 0) && (
        <Warning className="mt-6">
          {added.length > 0 && `${count(added.length, "new order")} since these routes were made. `}
          {gone.length > 0 && `${gone.map((s) => s.customer).join(", ")}: already picked up or canceled. `}
          Make routes again to update them.
        </Warning>
      )}

      {plan && !planned.length && <Empty>No orders are waiting for a driver today.</Empty>}
      {plan && planned.length > 0 && (
        <div className={`mt-8 transition-opacity ${busy ? "opacity-60" : ""}`} aria-busy={!!busy}>
          <RoutesMap plan={plan} />
          <p className="mt-3 text-[13px] text-[var(--color-muted)]">
            Leaving {plan.start.name} at {clock(plan.leave_at)}
            {plan.window && ` · Delivery window ${range(plan.window)}`} · Lines show the order of stops, not the roads.
          </p>

          <div className="mt-8 grid gap-x-10 gap-y-10 lg:grid-cols-2">
            {plan.routes.map((r, i) => {
              const other = plan.routes.find((x) => x !== r)?.driver;
              return (
                <section key={r.driver.id} aria-label={`${r.driver.name}’s route`} className="min-w-0">
                  <header className="border-b border-[var(--color-hairline-strong)] pb-3">
                    <h2 className="display flex items-center gap-3 text-[24px] leading-none">
                      <span className="size-4 shrink-0" style={{ background: LOOKS[i % 2].bg, borderRadius: LOOKS[i % 2].radius }} aria-hidden />
                      {r.driver.name}
                    </h2>
                    <p className="tnum mt-2 text-[14px] text-[var(--color-muted)]">
                      {count(r.stops.length, "stop")}
                      {r.stops.length > 0 && ` · ${r.miles.toLocaleString("en-US", { maximumFractionDigits: 1 })} mi · finishes about ${r.done_at ? clock(r.done_at) : "–"}`}
                    </p>
                    {r.late && <Warning className="mt-3">Too late: at least one stop would be reached after the delivery window ends{plan.window && ` at ${clock(plan.window[1])}`}. {other ? `Try moving a stop to ${other.name}.` : "Try adding a second driver."}</Warning>}
                  </header>
                  {r.stops.length === 0 && <Empty>No stops.</Empty>}
                  <ol>
                    {r.stops.map((s, n) => {
                      const lines = data.orders.find((o) => o.id === s.id)?.lines;
                      const holder = drivers.find((d) => d.id === s.driver)?.name ?? "another driver";
                      return (
                        <li key={s.id} className="flex gap-3.5 border-b border-[var(--color-hairline)] py-4">
                          <span className="tnum grid size-7 shrink-0 place-items-center text-[13px] font-medium" style={{ background: LOOKS[i % 2].bg, color: LOOKS[i % 2].fg, borderRadius: LOOKS[i % 2].radius }}>{n + 1}</span>
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                              <p className="text-[15px] font-medium">{s.customer}</p>
                              <p className="tnum text-[14px]">{range(s.between)}</p>
                            </div>
                            <p className="mt-1 flex items-start gap-1.5 text-[13px] text-[var(--color-muted)]">
                              <MapPin size={13} className="mt-0.5 shrink-0" aria-hidden />
                              <span className="min-w-0 break-words">{s.address || "No address"}</span>
                            </p>
                            <p className="mt-1.5 text-[13px]">
                              <span className="text-[var(--color-muted)]">{count(s.units, "item")}{lines?.length ? ": " : ""}</span>
                              {lines?.map((l) => `${l.qty > 1 ? `${l.qty} × ` : ""}${byId(l.id)?.name ?? l.id}`).join(", ")}
                            </p>
                            {!s.location && <Warning className="mt-2.5">This address couldn’t be found on the map, so its place in the route and its time are guesses. Check the address.</Warning>}
                            {(s.sent || other) && (
                              <div className="mt-2 flex min-h-8 flex-wrap items-center justify-between gap-x-4 gap-y-1">
                                {s.sent ? <Pill tone={s.driver === r.driver.id ? "good" : "warn"}>{s.driver === r.driver.id ? "Sent" : `With ${holder} until you send`}</Pill> : <span />}
                                {other && (
                                  <button type="button" className="py-2 text-[13px]" disabled={!!busy} onClick={() => move(s.id, other.id)} aria-label={`Move ${s.customer} to ${other.name}`}>
                                    <span className="btn-text text-[13px]">Move to {other.name}</span>
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ol>
                </section>
              );
            })}
          </div>

          <div className="mt-10 flex flex-wrap items-center gap-x-6 gap-y-4">
            <button className="btn btn-lg btn-primary w-full sm:w-auto" disabled={!!busy} onClick={send}>
              {busy === "send" ? "Sending…" : unsent ? "Send routes" : "Send routes again"}
            </button>
            <label className="flex min-h-11 cursor-pointer items-center gap-2.5 text-[14px]">
              <input type="checkbox" className="size-4 accent-[var(--color-ink)]" checked={text} disabled={!!busy} onChange={(e) => setText(e.target.checked)} />
              Text members their delivery time
            </label>
          </div>
        </div>
      )}
    </>
  );
}

function Warning({ children, className = "", alert }: { children: React.ReactNode; className?: string; alert?: boolean }) {
  return (
    <p role={alert ? "alert" : undefined} className={`flex items-start gap-2 bg-[var(--color-clay)]/10 px-3 py-2 text-[13px] text-[var(--color-clay)] ${className}`}>
      <TriangleAlert size={15} strokeWidth={1.8} className="mt-0.5 shrink-0" aria-hidden />
      <span>{children}</span>
    </p>
  );
}

// Esri's basemaps, as on the site's other maps (no key needed).
const ESRI = "https://services.arcgisonline.com/ArcGIS/rest/services/Canvas";
const LIGHT = [`${ESRI}/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}`, `${ESRI}/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}`];
const DARK = [`${ESRI}/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}`, `${ESRI}/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}`];
const at = (p: Point): LatLng | null => (p ? [p[1], p[0]] : null);

/** Every route from the pickup through its numbered stops. Stops with no location aren't drawn. */
function RoutesMap({ plan }: { plan: Plan }) {
  const box = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<{ L: typeof import("leaflet"); m: LeafletMap; g: LayerGroup } | null>(null);

  useEffect(() => {
    let off = false, m: LeafletMap | null = null, obs: MutationObserver | null = null;
    void import("leaflet").then((lib) => {
      const L = lib.default ?? lib;
      if (off || !box.current) return;
      // One finger scrolls the page on a phone; two fingers move the map.
      m = L.map(box.current, { scrollWheelZoom: false, dragging: !L.Browser.mobile, zoomSnap: 0.25 }).setView(CLUB_AT, 11);
      m.attributionControl.setPrefix(false);
      let tiles: TileLayer[] = [];
      const draw = () => {
        tiles.forEach((t) => t.remove());
        tiles = (document.documentElement.dataset.theme === "dark" ? DARK : LIGHT).map((url, i) => L.tileLayer(url, { attribution: i ? undefined : "Esri, HERE, Garmin, &copy; OpenStreetMap contributors", maxNativeZoom: 16, maxZoom: 18 }).addTo(m!));
      };
      draw();
      obs = new MutationObserver(draw);
      obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
      setMap({ L, m, g: L.layerGroup().addTo(m) });
    });
    return () => {
      off = true;
      obs?.disconnect();
      m?.remove();
    };
  }, []);

  useEffect(() => {
    if (!map) return;
    const { L, m, g } = map;
    g.clearLayers();
    const all = L.latLngBounds([]);
    const taken = new Map<string, number>(); // stops at one address sit side by side
    const pin = (p: LatLng, html: string, z: number) => {
      const k = taken.get(p.join()) ?? 0;
      taken.set(p.join(), k + 1);
      all.extend(p);
      L.marker(p, { icon: L.divIcon({ className: "club-pin", html, iconSize: [26, 26], iconAnchor: [13 - 22 * k, 13] }), keyboard: false, interactive: false, zIndexOffset: z }).addTo(g);
    };
    const start = at(plan.start.location);
    plan.routes.forEach((r, i) => {
      const look = LOOKS[i % 2];
      const path = [start, ...r.stops.map((s) => at(s.location))].filter((p) => p !== null);
      const line = L.polyline(path, { weight: 3, opacity: 0.75, dashArray: i ? "3 7" : undefined, interactive: false }).addTo(g);
      (line.getElement() as SVGElement | undefined)?.style.setProperty("stroke", look.bg); // follows light and dark
      r.stops.forEach((s, n) => {
        const p = at(s.location);
        if (p) pin(p, `<span class="tnum" data-pin="${i}" style="width:26px;height:26px;display:grid;place-items:center;font-size:13px;font-weight:600;background:${look.bg};color:${look.fg};border-radius:${look.radius};box-shadow:0 0 0 2px var(--color-canvas)">${n + 1}</span>`, 200 - n);
      });
    });
    if (start) pin(start, `<span class="club-pin-club" style="box-shadow:0 0 0 2px var(--color-canvas)">V</span>`, 500);
    if (all.isValid()) m.fitBounds(all, { padding: [36, 36], maxZoom: 14, animate: false });
  }, [map, plan]);

  return (
    <div
      ref={box}
      role="region"
      aria-label={`Map of ${plan.routes.map((r) => `${r.driver.name}’s ${count(r.stops.length, "stop")}`).join(" and ")}`}
      className="club-map relative z-0 h-[320px] border border-[var(--color-hairline)] sm:h-[440px]"
    />
  );
}
