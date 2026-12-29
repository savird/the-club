import type { LatLng } from "@/lib/geo";
import type { Road } from "@/lib/roads";
import { call, clubOf, metersBetween, point, type Order } from "./driver";

/**
 * The road ahead: from where the driver is now to the next stop, with the drive time (cfs-ios LiveRoute.swift). Worked
 * out again as the driver moves, but not on every fix: the router is a shared public one.
 */
export class LiveRoute {
  leg: LatLng[] | null = null; // driver -> next stop
  after: LatLng[] | null = null; // Val -> member, while the bag still has to be picked up
  member: LatLng | null = null;
  arrival: number | null = null;
  miles: number | null = null;
  private order = "";
  private pickedUp = false;
  private from: LatLng | null = null;
  private asked = 0;
  private busy = false;
  private run = 0;

  constructor(private changed: () => void) {}

  minutes(now: number) {
    return this.arrival === null ? null : Math.max(1, Math.round((this.arrival - now) / 60_000));
  }

  /** Called every second; asks for a new route only when there's a reason to. */
  update(order: Order | null, here: LatLng | null) {
    if (!order) {
      if (this.order) this.reset("", false);
      return;
    }
    const out = order.status === "out";
    if (order.id !== this.order || out !== this.pickedUp) this.reset(order.id, out);
    if (this.busy) return;
    const since = Date.now() - this.asked;
    const moved = here ? (this.from ? metersBetween(this.from, here) : Infinity) : 0;
    if (this.asked && !(moved > 250 && since > 20_000) && since < 60_000) return;
    this.asked = Date.now();
    this.busy = true;
    const run = this.run;
    void this.load(order, here, run).finally(() => {
      if (run === this.run) this.busy = false;
    });
  }

  private reset(order: string, pickedUp: boolean) {
    this.run++;
    this.busy = false;
    this.leg = this.after = this.member = this.from = this.arrival = this.miles = null;
    this.asked = 0;
    this.order = order;
    this.pickedUp = pickedUp;
  }

  private async load(order: Order, here: LatLng | null, run: number) {
    const club = clubOf(order), out = order.status === "out";
    let spot = this.member ?? point(order.location);
    if (!spot && order.address_line)
      spot = await call<{ at: LatLng | null }>(`road?${new URLSearchParams({ find: order.address_line })}`).then((d) => d.at, () => null);
    const stop = out ? spot : club;
    const [after, ahead] = await Promise.all([
      out ? null : this.after ?? (spot ? this.road(club, spot).then((r) => r?.path ?? null) : null),
      here && stop ? this.road(here, stop) : null,
    ]);
    if (run !== this.run) return;
    this.member = spot;
    this.after = after;
    // No answer (no signal): keep the last route and arrival time rather than blanking the map.
    if (ahead) {
      this.leg = ahead.path;
      this.arrival = Date.now() + ahead.seconds * 1000;
      this.miles = ahead.miles;
      this.from = here;
    }
    this.changed();
  }

  private road(a: LatLng, b: LatLng) {
    return call<{ road: Road | null }>(`road?from=${a.join()}&to=${b.join()}`).then((d) => d.road, () => null);
  }
}
