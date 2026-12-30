"use client";

import { useEffect, useRef, useState } from "react";
import type { LatLngBounds, LayerGroup, Map as LeafletMap, TileLayer } from "leaflet";
import "leaflet/dist/leaflet.css";
import { ScanSearch } from "lucide-react";
import { clubOf, milesText, placeOf } from "./driver";
import type { Dash } from "./dash";

// Esri's basemaps, as on the site's other maps (no key needed).
const ESRI = "https://services.arcgisonline.com/ArcGIS/rest/services/Canvas";
const LIGHT = [`${ESRI}/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}`, `${ESRI}/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}`];
const DARK = [`${ESRI}/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}`, `${ESRI}/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}`];
const isDark = () => document.documentElement.dataset.theme === "dark";
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * The map of the delivery: where the driver is now, the road to the next stop, Val and the member's address. An
 * overview: turn-by-turn is the Directions button, which opens the driver's maps app.
 */
export function RouteMap({ dash }: { dash: Dash }) {
  const { route, now, online } = dash;
  const order = dash.active, here = dash.position.here;
  const stage = dash.stage;
  const box = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<{ L: typeof import("leaflet"); m: LeafletMap; g: LayerGroup } | null>(null);
  const [moved, setMoved] = useState(false);
  const [dark, setDark] = useState(false);
  const bounds = useRef<LatLngBounds | null>(null);

  useEffect(() => {
    let off = false, m: LeafletMap | null = null, obs: MutationObserver | null = null;
    void import("leaflet").then((lib) => {
      const L = lib.default ?? lib;
      if (off || !box.current) return;
      m = L.map(box.current, { zoomControl: false, attributionControl: true, zoomSnap: 0.25 }).setView(clubOf(), 14);
      m.attributionControl.setPrefix(false);
      m.on("dragstart", () => setMoved(true));
      box.current.addEventListener("wheel", () => setMoved(true), { passive: true });
      box.current.addEventListener("touchstart", (e) => e.touches.length > 1 && setMoved(true), { passive: true });
      let tiles: TileLayer[] = [];
      let was: boolean | null = null;
      const draw = () => {
        const d = isDark();
        if (d === was) return;
        was = d;
        tiles.forEach((t) => t.remove());
        tiles = (d ? DARK : LIGHT).map((url, i) => L.tileLayer(url, { attribution: i ? undefined : "Esri, HERE, Garmin, &copy; OpenStreetMap contributors", maxNativeZoom: 16, maxZoom: 18 }).addTo(m!));
        setDark(d);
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

  const club = clubOf(order).join();
  const onRoute = stage === "toCustomer" || stage === "atDoor";
  const { leg, after, member } = route;
  const spot = here?.join() ?? "", name = order?.customer ?? "";
  useEffect(() => {
    if (!map) return;
    const { L, m, g } = map;
    g.clearLayers();
    const css = getComputedStyle(box.current!);
    const ink = css.getPropertyValue("--color-ink").trim(), copper = css.getPropertyValue("--color-copper").trim();
    const all = L.latLngBounds([]);
    const pin = (at: [number, number], cls: string, text: string, z: number) => {
      all.extend(at);
      L.marker(at, { icon: L.divIcon({ className: "d-pin", html: `<span class="${cls}">${text === "Val" ? "V" : ""}</span>${text === "Val" ? "" : `<em>${esc(text)}</em>`}`, iconSize: [24, 24], iconAnchor: [12, 12] }), keyboard: false, interactive: false, zIndexOffset: z }).addTo(g);
    };
    if (name && after) all.extend(L.polyline(after, { color: ink, opacity: 0.45, weight: 3.5, lineCap: "round", dashArray: "2 7", interactive: false }).addTo(g).getBounds());
    if (name && leg) all.extend(L.polyline(leg, { color: copper, weight: 5, lineCap: "round", lineJoin: "round", interactive: false }).addTo(g).getBounds());
    if (!onRoute) pin(club.split(",").map(Number) as [number, number], "d-pin-val", "Val", 100);
    if (name && member) pin(member, "d-pin-home", name, 200);
    if (spot) pin(spot.split(",").map(Number) as [number, number], "d-pin-car", "You", 500);
    bounds.current = all.isValid() ? all : null;
    if (!moved && bounds.current) m.fitBounds(all, { paddingTopLeft: [36, 44], paddingBottomRight: [36, 60], maxZoom: 14, animate: false }); // a view asked for during an animation is ignored
  }, [map, name, onRoute, club, leg, after, member, spot, moved, dark]);
  useEffect(() => setMoved(false), [stage]);

  let label = online ? (here ? "You’re online" : "Finding you…") : "Val";
  if (order) {
    const min = route.minutes(now);
    const left = min === null ? "" : ` · ${min} min${route.miles === null ? "" : ` · ${milesText(route.miles)} mi`}`;
    label = { toStore: `Heading to ${placeOf(order)}${left}`, atStore: `At ${placeOf(order)}`, toCustomer: `Driving to ${name}${left}`, atDoor: `At ${name}’s door` }[stage!];
  }
  return (
    <section className="relative z-0 h-[280px] shrink-0" aria-label={`Map. ${label}`}>
      <div ref={box} className="size-full" />
      {!online && !order && <div className="pointer-events-none absolute inset-0 z-[1000] bg-[var(--color-canvas)]/35" />}
      <p className="tnum absolute top-3 left-3 z-[1000] bg-[var(--color-canvas)]/90 px-2.5 py-1 text-[12px] font-medium" data-map-label>{label}</p>
      {moved && (
        <button type="button" onClick={() => setMoved(false)} aria-label="Show the whole route" className="absolute top-2 right-2 z-[1000] grid size-11 place-items-center bg-[var(--color-canvas)]/95">
          <ScanSearch size={20} strokeWidth={1.8} />
        </button>
      )}
    </section>
  );
}
