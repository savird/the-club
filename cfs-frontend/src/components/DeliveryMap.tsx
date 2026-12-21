"use client";

import { useEffect, useRef, useState } from "react";
import type { Map as LeafletMap, LayerGroup, TileLayer } from "leaflet";
import "leaflet/dist/leaflet.css";
import { CLUB_AT, DRIVER_AT, type RoutePlan } from "@/lib/geo";

/** One member's address to show (and route to from the Club). */
export type MapStop = { key: string; label: string; line: string; lat?: number; lng?: number; dim?: boolean };

// Esri's gray canvas basemap (no key needed): the streets, then a layer of street and place names.
const ESRI = "https://services.arcgisonline.com/ArcGIS/rest/services/Canvas";
const TILES = {
  light: [`${ESRI}/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}`, `${ESRI}/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}`],
  dark: [`${ESRI}/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}`, `${ESRI}/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}`],
};
const ATTRIBUTION = "Esri, HERE, Garmin, &copy; OpenStreetMap contributors";

const dark = () => document.documentElement.dataset.theme === "dark";
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * Where the driver is shown. Demo: there's no live GPS, so the driver jumps with the order's steps:
 * "start" a fixed spot near the Club (assigned, heading there), "club" at the Club (picked up),
 * "member" next to the member's address (arrived or delivered), "none" before a driver is assigned.
 */
export type DriverSpot = "none" | "start" | "club" | "member";

/**
 * A real street map of a delivery: the Club, the driver and each member's address, with the road
 * route driver -> Club (dashed, while heading to the Club) -> member (solid). No directions.
 */
export function DeliveryMap({
  stops,
  label,
  className = "",
  driver = "start",
}: {
  stops: MapStop[];
  label: string;
  className?: string;
  driver?: DriverSpot;
}) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<LeafletMap | null>(null);
  const layer = useRef<LayerGroup | null>(null);
  const tiles = useRef<TileLayer[]>([]);
  const [L, setL] = useState<typeof import("leaflet") | null>(null);
  const [plans, setPlans] = useState<Record<string, RoutePlan>>({});
  const [theme, setTheme] = useState(0); // bumps when the site's theme changes, to redraw in its colors
  const framed = useRef<string>(""); // what the view was last fitted to
  // read when drawing; redrawing (and re-framing) happens only when the routes change, so a page
  // that re-renders often (the admin board polls) doesn't keep moving the map under the viewer
  const latest = useRef(stops);
  latest.current = stops;

  // Leaflet touches window, so it loads in the browser only.
  useEffect(() => {
    let off = false;
    import("leaflet").then((m) => !off && setL(m.default ?? m));
    return () => {
      off = true;
    };
  }, []);

  // The map itself, once; the tiles follow the site's light/dark theme.
  useEffect(() => {
    if (!L || !box.current || map.current) return;
    const m = L.map(box.current, { scrollWheelZoom: false, zoomControl: true, attributionControl: true }).setView(CLUB_AT, 14);
    const set = () => (dark() ? TILES.dark : TILES.light);
    tiles.current = set().map((url, i) => L.tileLayer(url, { attribution: i === 0 ? ATTRIBUTION : undefined, maxZoom: 16 }).addTo(m));
    layer.current = L.layerGroup().addTo(m);
    map.current = m;
    const obs = new MutationObserver(() => {
      tiles.current.forEach((t, i) => t.setUrl(set()[i]));
      setTheme((n) => n + 1);
    });
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => {
      obs.disconnect();
      m.remove();
      map.current = null;
    };
  }, [L]);

  // The address and road route for each stop (cached by the server for a day).
  const want = stops.map((s) => `${s.key}|${s.line}|${s.lat ?? ""}|${s.lng ?? ""}`).join("\n");
  useEffect(() => {
    let off = false;
    const list = want ? want.split("\n").map((r) => r.split("|")) : [];
    const ask = list.length ? list : [["", "", "", ""]]; // no stops: still route the driver to the Club
    Promise.all(
      ask.map(async ([key, line, lat, lng]) => {
        const q = new URLSearchParams({ to: line });
        if (lat && lng) {
          q.set("lat", lat);
          q.set("lng", lng);
        }
        try {
          const r = await fetch(`/api/route?${q}`);
          return [key, (await r.json()) as RoutePlan] as const;
        } catch {
          return null;
        }
      }),
    ).then((rs) => !off && setPlans(Object.fromEntries(rs.filter((x): x is readonly [string, RoutePlan] => !!x))));
    return () => {
      off = true;
    };
  }, [want]);

  // Pins and routes
  useEffect(() => {
    const m = map.current, g = layer.current;
    if (!L || !m || !g) return;
    g.clearLayers();
    const css = getComputedStyle(document.documentElement);
    const ink = css.getPropertyValue("--color-ivory").trim() || "#111";
    const copper = css.getPropertyValue("--color-copper").trim() || "#b4532a";
    // nudge: shift a pin up and to the right (px) so it sits beside, not on top of, another pin
    const pin = (html: string, size: number, nudge = 0) =>
      L.divIcon({ html, className: "club-pin", iconSize: [size, size], iconAnchor: [size / 2 - nudge, size / 2 + nudge] });

    const all = Object.values(plans);
    const toClub = all[0]?.toClub;
    if (driver === "start" && toClub?.length) L.polyline(toClub, { color: copper, weight: 4, dashArray: "2 8", lineCap: "round", opacity: 0.9 }).addTo(g);
    const bounds = L.latLngBounds(driver === "start" ? [CLUB_AT, DRIVER_AT] : [CLUB_AT, CLUB_AT]);
    for (const s of latest.current) {
      const p = plans[s.key];
      if (!p?.dest) continue;
      if (p.toMember.length) L.polyline(p.toMember, { color: ink, weight: s.dim ? 3 : 5, opacity: s.dim ? 0.3 : 0.85, lineJoin: "round" }).addTo(g);
      L.marker(p.dest, {
        icon: pin(`<span class="club-pin-home" style="--pin:${copper};opacity:${s.dim ? 0.55 : 1}"></span>`, 26),
        title: `${s.label}: ${s.line}`,
        keyboard: false,
      })
        .bindTooltip(esc(s.label), { direction: "top", offset: [0, -12] })
        .addTo(g);
      bounds.extend(p.dest);
    }
    L.marker(CLUB_AT, { icon: pin(`<span class="club-pin-club">C</span>`, 26), title: "The Club", keyboard: false })
      .bindTooltip("The Club", { direction: "top", offset: [0, -12] })
      .addTo(g);
    const home = plans[latest.current[0]?.key ?? ""]?.dest;
    const at = driver === "start" ? DRIVER_AT : driver === "club" ? CLUB_AT : driver === "member" ? home : null;
    if (at) {
      L.marker(at, { icon: pin(`<span class="club-pin-driver" style="--pin:${copper}"></span>`, 30, driver === "start" ? 0 : 18), title: "Driver", keyboard: false, zIndexOffset: 500 })
        .bindTooltip("Driver", { direction: "top", offset: [driver === "start" ? 0 : 18, driver === "start" ? -14 : -32] })
        .addTo(g);
    }
    // re-frame when the routes or the driver change, not on every redraw (e.g. a theme switch)
    const fit = `${Object.keys(plans).join()}|${Object.values(plans).map((p) => p.dest?.join()).join()}|${driver}`;
    if (framed.current !== fit) {
      m.fitBounds(bounds, { padding: [36, 36], maxZoom: 15 });
      framed.current = fit;
    }
  }, [L, plans, theme, driver]);

  return <div ref={box} role="img" aria-label={label} className={`club-map relative z-0 ${className}`} />;
}
