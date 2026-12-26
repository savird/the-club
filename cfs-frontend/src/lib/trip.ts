// The delivery trip report (Arizona adult-use): what the backend files when a driver finishes a delivery
// (cfs-backend/app/core/trip_report.py). Times are Unix seconds. null means nobody recorded it, and the
// page says so; nothing is filled in here.

/** What the page needs of an order (GET /api/orders/:id). */
export type LiveOrder = {
  id: string;
  status: "confirmed" | "packed" | "out" | "delivered" | "canceled";
  driver: { id?: string; name: string; vehicle?: string; plate?: string } | null;
  /** The record itself: only for the member who placed the order, signed in, and the team. */
  trip_report?: FiledTrip | null;
  /** Its number and time, once it's filed. */
  trip_filed?: { number: string; filed_at: number } | null;
};

export type FiledTrip = {
  number: string;
  order: string;
  outcome: "delivered" | "returned";
  filed_at: number;
  retain_until: string; // YYYY-MM-DD
  licensee: { name: string; license: string; address: string; inspection_contact: string } | null;
  agent: { id?: string | null; name: string | null; card: string | null };
  vehicle: { description: string | null; plate: string | null; unit: string | null };
  consumer: { name: string | null; address: string; label: string; dob: string | null };
  window: string;
  times: Record<"placed" | "accepted" | "at_store" | "depart" | "arrive" | "handoff" | "end", number | null>;
  id_check: { valid_id: boolean; name_match: boolean; age_21: boolean; dob: string | null; age: number | null; by: string | null; at: number | null } | null;
  signature: { name: string; at: number } | null;
  problem: { reason: string; text: string; at: number; by: string } | null;
  items: { sku: string; name: string; brand: string; category: string; format: string; potency: string; qty: number; retail_each: number; retail_value: number; package: string | null }[];
  retail_value: number;
  weights: { flower_g: number; concentrate_g: number; thc_mg: number };
  charged: number;
  promo?: string | null;
  payment?: { processor: string; method: string; id: string; account: string; status: string; trace?: string } | null;
  events: { at: number; event: string; by: string | null }[];
  checks: { label: string; detail: string; cite: string; status: "pass" | "fail" | "not_collected" }[];
  digest: string;
};
