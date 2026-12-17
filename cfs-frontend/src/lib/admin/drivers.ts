// The delivery team the admin can assign (demo roster built from the fictional names and fleet in
// the backend's compliance.json). Call after loadData().
import { COMPLIANCE } from "@/lib/data";
import type { Driver } from "./store";

export const drivers = (): Driver[] =>
  COMPLIANCE.drivers.first.slice(0, 6).map((first, i) => {
    const v = COMPLIANCE.fleet[i % COMPLIANCE.fleet.length];
    return { id: `d${i + 1}`, name: `${first} ${COMPLIANCE.drivers.last[i]}`, vehicle: `${v.color} ${v.make} ${v.model}`, plate: v.plate };
  });
