import { KEYS, metersBetween, saved } from "./driver";
import type { LatLng } from "@/lib/geo";

/**
 * The driver's real position, only while they're online (cfs-ios LocationService.swift). A browser gives it only while
 * this page is on screen: it stops behind a maps app or a locked screen, and starts again when the driver comes back.
 */
export class Position {
  access: "notAsked" | "allowed" | "denied" = "notAsked";
  /** False when the phone gives only an approximate spot, which is miles off: no use for a route. */
  precise = true;
  here: LatLng | null = null;
  accuracy = 0;
  running = false;
  private at = 0;
  private watch = 0;
  private delivering = false;

  constructor(private changed: () => void) {}

  /** What the browser already knows, without asking the driver. */
  async read() {
    const p = await navigator.permissions?.query({ name: "geolocation" }).catch(() => null);
    const take = () => {
      if (!p) return;
      if (p.state === "granted") this.access = "allowed";
      else if (p.state === "denied") this.deny();
      this.changed();
    };
    take();
    p?.addEventListener("change", take);
  }

  /** Shows the browser's own question, if it has one to ask. */
  ask(): Promise<void> {
    saved.set(KEYS.asked, "1");
    return new Promise((done) => {
      if (!navigator.geolocation) {
        this.deny();
        return done();
      }
      const answer = (ok: boolean) => {
        if (ok) this.access = "allowed";
        else this.deny();
        done();
      };
      // no fix yet (indoors) isn't a no
      navigator.geolocation.getCurrentPosition((p) => (this.take(p), answer(true)), (e) => answer(e.code !== e.PERMISSION_DENIED), { timeout: 8000, maximumAge: 30_000 });
    });
  }

  private deny() {
    this.stop();
    this.access = "denied";
  }

  /** Follows the driver: closely on a delivery, more loosely (easier on the battery) between orders. */
  start(delivering: boolean) {
    if (this.access !== "allowed" || (this.running && delivering === this.delivering)) return;
    navigator.geolocation.clearWatch(this.watch);
    this.delivering = delivering;
    this.running = true;
    this.watch = navigator.geolocation.watchPosition(
      (p) => this.take(p),
      (e) => {
        if (e.code === e.PERMISSION_DENIED) this.deny();
        this.changed();
      },
      { enableHighAccuracy: delivering, maximumAge: delivering ? 2000 : 15_000 },
    );
  }

  stop() {
    if (this.running) navigator.geolocation.clearWatch(this.watch);
    this.running = false;
    this.here = null;
  }

  /** Back on screen: an old spot isn't where they are, and some browsers don't start again by themselves. */
  resume() {
    if (!this.running) return;
    if (!this.fresh(20)) this.here = null;
    this.running = false;
    navigator.geolocation.clearWatch(this.watch);
    this.start(this.delivering);
  }

  fresh(seconds: number) {
    return Date.now() - this.at < seconds * 1000;
  }

  private take(p: GeolocationPosition) {
    const { latitude, longitude, accuracy } = p.coords;
    if (Date.now() - p.timestamp > 60_000) return;
    this.precise = accuracy <= 1000;
    // very rough fixes (indoors, just after starting) would put the car in the wrong street
    if (accuracy <= 200) {
      this.here = [latitude, longitude];
      this.accuracy = accuracy;
      this.at = Date.now();
    } else if (!this.precise) this.here = null;
    this.changed();
  }

  /** Meters from the driver to a point, less what the GPS may be off by. */
  meters(to: LatLng | null): number | null {
    return this.here && to ? Math.max(0, metersBetween(this.here, to) - this.accuracy) : null;
  }
}
