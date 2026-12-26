// Demo data. Products, brands, descriptions and photos come from the Sol Flower (Copperstate Farms)
// menu, used with the founder's permission; ratings, member prices, people and addresses are demo values.
// Field names match the catalog.json spec in the demo brief so the real menu can drop in.

// The catalog, bundles, members, persona, settings and limits are owned by the backend
// (cfs-backend/data) and fetched from its GET /data. Everything below is filled in by setData():
// on the server by loadData() (lib/data-server.ts), in the browser by <DataProvider> in the root layout.
// The exports are live bindings (`let`), so read them inside functions and components, never at a
// module's top level, where they are still empty.
export type Category =
  | "Flower"
  | "Pre-rolls"
  | "Vapes"
  | "Edibles"
  | "Concentrates"
  | "Tinctures"
  | "Topicals";

export type Product = {
  id: string;
  brand: string;
  house_brand: boolean;
  name: string;
  category: Category;
  strain_type: "Indica" | "Sativa" | "Hybrid" | "CBD";
  format: string;
  potency: string;
  effects: string[];
  flavor: string[];
  retail_price: number;
  member_price: number;
  in_stock: boolean;
  description: string;
  image: string;
  rating: number;
  review_count: number;
  source_url?: string;
  /** Optional second photograph (detail, texture, open pack). Shown on hover in the product grid. */
  image_alt?: string;
};


export type Bundle = { brand: string; category: string; format: string; min_qty: number; price_each: number };
export type PastOrder = { id: string; date: string; items: string[]; lines: { id: string; qty: number }[]; total: number };
export type Address = { id: string; label: string; line: string; note: string; location?: [number, number] /* [lng, lat] */ };
type BaseMember = {
  first: string; last: string; email: string; phone: string; since: string; plan: string; address: string; bank: string;
  likes: string[]; dislikes: string[]; pastOrders: PastOrder[]; addresses: Address[]; weekly_picks: { id: string; reason: string }[];
};
type MemberAccount = { id: string; first: string; last: string; email: string; password: string; phone: string };
export type Member = BaseMember & MemberAccount;
type Subscribe = { pct: number; pct_multi: number; multi_at: number; weeks: number[]; default_weeks: number };

/** The delivery compliance demo data (fleet, drivers, licence, rule citations): trip report and admin drivers. */
export type Compliance = {
  license_type: string;
  rule_set: string;
  premises: { name: string; license: string; address: string; inspection_contact: string };
  max_vehicle_retail_value: number;
  inspection_window_hours: number;
  records_retention_note: string;
  fleet: { unit: string; year: number; make: string; model: string; color: string; plate: string; vin6: string }[];
  drivers: { first: string[]; last: string[] };
  references: { cite: string; subject: string }[];
  sections: Record<"trip_plan" | "register" | "usage" | "order" | "limit" | "checks" | "custody" | "references", { cite: string; why: string }>;
};

/** Cannabinoids and terpenes as printed on the product's menu page (cfs-backend/data/profiles.json): [name, value]. */
export type LabProfile = {
  cannabinoids?: [string, string][];
  terpenes?: [string, string][];
  total_terpenes?: string;
  /** Terpenes the product description names without amounts. */
  named_terpenes?: string[];
  source?: string;
  read_on?: string;
};

/** What the backend's GET /data returns. */
export type ShopData = {
  catalog: Product[];
  bundles: Bundle[];
  member: BaseMember;
  members: { members: MemberAccount[] };
  persona: { name: string; role: string };
  settings: {
    tax_rate: number;
    delivery_slots: Record<"Today" | "Tomorrow", string[]>;
    membership: { monthly: number; yearly: number };
    box: { size: number; pct: number };
    subscribe: Subscribe;
  };
  limits: { total_grams: number; concentrate_grams: number };
  compliance: Compliance;
  /** Missing when an older backend is still running. */
  profiles?: { products: Record<string, LabProfile> };
};

/**
 * Editorial plates: every product photo is set on one warm ground at 4:5 (public/img/products/editorial,
 * made from the menu photos). The alternate plate is a close detail of the same pack on a deeper ground,
 * used until a real second photograph is supplied as `image_alt` in the catalog.
 */
export const plateImage = (image: string) => image.replace(/^\/img\/products\/([^/]+)\.jpg$/, "/img/products/editorial/$1.jpg");
/** The same plate with its grey ground cut out (public/img/products/cutout, made by scripts/cutout-plates.py),
 * so a tile can sit on the page colour and show the grey only on hover. */
export const plateCutout = (image: string) => image.replace(/^\/img\/products\/([^/]+)\.jpg$/, "/img/products/cutout/$1.webp");
export const plateAlt = (p: { image: string; image_alt?: string }) =>
  p.image_alt ?? p.image.replace(/^\/img\/products\/([^/]+)\.jpg$/, "/img/products/editorial/$1-alt.jpg");

const CATEGORY_NAMES: Category[] = ["Flower", "Pre-rolls", "Vapes", "Edibles", "Concentrates", "Topicals"];

export const EFFECTS = ["Relaxed", "Calm", "Happy", "Sleepy", "Energetic", "Creative", "Focused"];
export let BRANDS: string[] = [];


export let PRODUCTS: Product[] = [];

export const byId = (id: string) => PRODUCTS.find((x) => x.id === id)!;
export const findProduct = (id: string) => PRODUCTS.find((x) => x.id === id);

export let CATEGORIES: { name: Category; count: number }[] = [];

// bundles.json shape: brand, category, format, minimum quantity, price each
export let BUNDLES: Bundle[] = [];

export const bundleFor = (p: Product) =>
  BUNDLES.find((b) => b.brand === p.brand && b.category === p.category && b.format === p.format);

/** Price per item for a given quantity: bundle price once the minimum is met, else member price. */
export const unitPrice = (p: Product, qty: number) => {
  const b = bundleFor(p);
  return b && qty >= b.min_qty ? b.price_each : p.member_price;
};

/** The demo member accounts (members.json), each on top of the base profile in member.json. */
export let MEMBERS: Member[] = [];
/** The demo account (scott): finishing the join flow (and ?as=member) signs you in as it. Signed out is a guest, no account. The others are reached only by signing in. */
export const DEMO_MEMBER_ID = "scott";
export let DEFAULT_MEMBER = {} as Member;
export const memberById = (id?: string | null): Member => MEMBERS.find((m) => m.id === id) ?? DEFAULT_MEMBER;
/** Demo sign-in: an account's email or mobile number, and its password. Checked in the browser only. */
export function findMember(login: string, password: string): Member | null {
  const l = login.trim().toLowerCase();
  const digits = l.replace(/\D/g, "").slice(-10);
  return (
    MEMBERS.find(
      (m) =>
        (m.email.toLowerCase() === l || (digits.length === 10 && m.phone.replace(/\D/g, "").slice(-10) === digits)) &&
        m.password === password,
    ) ?? null
  );
}

export let TAX_RATE = 0; // fixed demo rate (settings.json)
/** Demo membership fees (the pitch shows real numbers; Copperstate sets them before launch). */
export let PLANS: { name: string; perMonth: number; billed: string }[] = [];
/** How much less members pay than retail across the menu, as a whole percent (every product is the same today). */
export let MEMBER_SAVE_PCT = 0;
/** The Box: any `size` items in one order take `pct` off the member subtotal (mix and match). */
export let BOX = { size: 0, pct: 0 };

/** Grams a line counts toward Arizona's limit, from its format ("14 × 0.5 g pre-rolls", "3.5 g (1/8 oz)"). */
function limitGrams(p: Product, qty: number) {
  const pack = p.format.match(/(\d+)\s*×\s*([\d.]+)\s*g/);
  if (pack) return Number(pack[1]) * Number(pack[2]) * qty;
  const one = p.format.match(/([\d.]+)\s*g\b/);
  return one ? Number(one[1]) * qty : 0;
}

/** Arizona adult-use (21+) limit per order: 1 oz in total, no more than 5 g of it concentrate
 *  (vapes count as concentrate). Null when the order passes. Same rule as the agent's shop.limit_problem. */
export function limitProblem(lines: { id: string; qty: number }[]): string | null {
  let total = 0;
  let conc = 0;
  for (const l of lines) {
    const p = byId(l.id);
    if (!p || !["Flower", "Pre-rolls", "Concentrates", "Vapes"].includes(p.category)) continue;
    const g = limitGrams(p, l.qty);
    total += g;
    if (p.category === "Concentrates" || p.category === "Vapes") conc += g;
  }
  const n = (x: number) => String(Math.round(x * 100) / 100);
  if (conc > LIMITS.concentrate_grams)
    return `It has ${n(conc)} g of concentrate and vape oil, and Arizona allows ${LIMITS.concentrate_grams} g per order.`;
  if (total > LIMITS.total_grams) return `It comes to ${n(total)} g, and Arizona allows 1 ounce (${LIMITS.total_grams} g) per order.`;
  return null;
}
/** Box discount on a member subtotal, rounded to the cent; zero until the cart holds a full box. */
export const boxDiscount = (count: number, memberSubtotal: number) =>
  count >= BOX.size ? Math.round(memberSubtotal * BOX.pct) / 100 : 0;
export let DELIVERY_SLOTS: Record<"Today" | "Tomorrow", string[]> = { Today: [], Tomorrow: [] };
export let ADDRESSES: Address[] = [];
export const money = (n: number) =>
  n.toLocaleString("en-US", { style: "currency", currency: "USD" });

export let PERSONA = { name: "", role: "" };

export let PAST_ORDERS: PastOrder[] = [];
/** The member's usual: their most recent order. */
export let USUAL = {} as PastOrder;
/** What membership has saved the demo member so far: retail value minus what they paid, over every past order. */
export let MEMBER_SAVED = 0;
/** This week's picks Val chose for the member (also what she texts on Fridays). */
export let WEEKLY_PICKS: { id: string; reason: string }[] = [];

/** Subscribe & Save: any item repeats on its own schedule at an extra discount (replaces the monthly box). */
export let SUBSCRIBE: Subscribe = { pct: 0, pct_multi: 0, multi_at: 0, weeks: [], default_weeks: 0 };
/** Subscribe & Save percentage for a member with `count` subscriptions (the higher rate from SUBSCRIBE.multi_at on). */
export const subscribePct = (count: number) => (count >= SUBSCRIBE.multi_at ? SUBSCRIBE.pct_multi : SUBSCRIBE.pct);
export const subscribePrice = (price: number, pct: number = SUBSCRIBE.pct) => Math.round(price * (100 - pct)) / 100;
export const everyLabel = (weeks: number) => (weeks === 1 ? "Every week" : `Every ${weeks} weeks`);

export let COMPLIANCE = {} as Compliance;
let PROFILES: Record<string, LabProfile> = {};
/** Menu-listed cannabinoids and terpenes for a product, if its menu page lists any. */
export const labProfile = (id: string): LabProfile | undefined => PROFILES[id];
let LIMITS: ShopData["limits"] = { total_grams: 0, concentrate_grams: 0 };
let loaded: ShopData | null = null;

/** Fills every export above from the backend's data. Cheap to call again with the same object. */
export function setData(d: ShopData) {
  if (loaded === d) return;
  loaded = d;
  const { catalog, bundles, member, members, persona, settings, limits, compliance } = d;
  PRODUCTS = catalog;
  BRANDS = [...new Set(catalog.map((p) => p.brand))].sort();
  CATEGORIES = CATEGORY_NAMES.map((name) => ({ name, count: catalog.filter((x) => x.category === name).length }));
  BUNDLES = bundles;
  MEMBERS = members.members.map((m) => ({ ...member, ...m }));
  DEFAULT_MEMBER = MEMBERS.find((m) => m.id === DEMO_MEMBER_ID) ?? MEMBERS[0];
  TAX_RATE = settings.tax_rate;
  PLANS = [
    { name: "Monthly", perMonth: settings.membership.monthly, billed: `$${settings.membership.monthly} billed each month. Cancel anytime.` },
    { name: "Yearly", perMonth: Math.round((settings.membership.yearly / 12) * 100) / 100, billed: `$${settings.membership.yearly} billed once a year.` },
  ];
  MEMBER_SAVE_PCT = catalog.length
    ? Math.round((catalog.reduce((s, p) => s + (1 - p.member_price / p.retail_price), 0) / catalog.length) * 100)
    : 0;
  BOX = settings.box;
  DELIVERY_SLOTS = settings.delivery_slots;
  ADDRESSES = member.addresses;
  PERSONA = persona;
  PAST_ORDERS = member.pastOrders;
  USUAL = PAST_ORDERS[0];
  MEMBER_SAVED =
    Math.round(
      PAST_ORDERS.reduce((s, o) => s + o.lines.reduce((r, l) => r + (findProduct(l.id)?.retail_price ?? 0) * l.qty, 0) - o.total, 0) * 100,
    ) / 100;
  WEEKLY_PICKS = member.weekly_picks;
  SUBSCRIBE = settings.subscribe;
  LIMITS = limits;
  COMPLIANCE = compliance;
  PROFILES = d.profiles?.products ?? {};
}
