// Products, brands, descriptions, photos and potency come from the Sol Flower (Copperstate Farms) menu, used
// with the founder's permission. Ratings and review counts are still placeholder values.

// The catalog, bundles, persona, settings and limits are owned by the backend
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
  | "Topicals"
  | "Accessories";

export type Product = {
  id: string;
  brand: string;
  house_brand: boolean;
  name: string;
  category: Category;
  /** Empty when the menu lists none (accessories, some drinks). */
  strain_type: "Indica" | "Sativa" | "Hybrid" | "CBD" | "";
  format: string;
  potency: string;
  effects: string[];
  flavor: string[];
  retail_price: number;
  member_price: number;
  /** Confirmed in stock just now. False when it's unknown too: `stock` tells the two apart. */
  in_stock: boolean;
  stock?: { status: "in_stock" | "out_of_stock" | "unknown"; checkedAt: string | null; left?: number };
  description: string;
  image: string;
  rating: number;
  /** 0 for a product nobody has rated: show no rating then. */
  review_count: number;
  source_url?: string;
  /** Optional second photograph (detail, texture, open pack). Shown on hover in the product grid. */
  image_alt?: string;
  /** No longer sold: left out of the shop, still found by id for orders that have it. */
  retired?: boolean;
};


export type Bundle = { brand: string; category: string; format: string; min_qty: number; price_each: number };
export type Address = { id: string; label: string; line: string; location?: [number, number] | null /* [lng, lat] */ };
/** A customer's own account, as GET /api/account/me returns it. */
export type Member = { id: string; username?: string; first: string; last: string; email: string; phone: string; since: string; plan: string; addresses: Address[] };
type Subscribe = { pct: number; weeks: number[]; default_weeks: number };

/** The delivery rules a trip report cites. The licensee comes with each report, once it has been confirmed. */
export type Compliance = {
  license_type: string;
  rule_set: string;
  max_vehicle_retail_value: number;
  inspection_window_hours: number;
  records_retention_note: string;
  references: { cite: string; subject: string }[];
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
  persona: { name: string; role: string };
  settings: {
    tax_rate: number;
    service_fee_pct: number;
    payments: { bank_connected: boolean };
    delivery_slots: Record<string, string[]>;
    /** `free`: joining costs nothing now, whichever plan. Missing when an older backend is still running. */
    membership: { monthly: number; yearly: number; free?: boolean };
    box: { size: number; pct: number };
    subscribe: Subscribe;
  };
  limits: { total_grams: number; concentrate_grams: number; products_max: number };
  compliance: Compliance;
  /** Missing when an older backend is still running. */
  profiles?: { products: Record<string, LabProfile> };
};

/**
 * Editorial plates: every product photo is set on one warm ground at 4:5 (public/img/products/editorial,
 * made from the menu photos). The alternate plate is a close detail of the same pack on a deeper ground,
 * used until a real second photograph is supplied as `image_alt` in the catalog.
 */
/** Photos from the store's menu (public/img/products/menu, made by inventory_scraper) come as a square .jpg and
 * a 4:5 cut-out .webp of the same name; the cut-out serves for every plate. */
const menuCut = (image: string) => image.replace(/^(\/img\/products\/menu\/[^/]+)\.jpg$/, "$1.webp");
export const plateImage = (image: string) => menuCut(image).replace(/^\/img\/products\/([^/]+)\.jpg$/, "/img/products/editorial/$1.jpg");
/** The same plate with its grey ground cut out (public/img/products/cutout, made by scripts/cutout-plates.py),
 * so a tile can sit on the page colour and show the grey only on hover. */
export const plateCutout = (image: string) => menuCut(image).replace(/^\/img\/products\/([^/]+)\.jpg$/, "/img/products/cutout/$1.webp");
export const plateAlt = (p: { image: string; image_alt?: string }) =>
  p.image_alt ?? menuCut(p.image).replace(/^\/img\/products\/([^/]+)\.jpg$/, "/img/products/editorial/$1-alt.jpg");

const CATEGORY_NAMES: Category[] = ["Flower", "Pre-rolls", "Vapes", "Edibles", "Concentrates", "Topicals", "Accessories"];

export const EFFECTS = ["Relaxed", "Calm", "Happy", "Sleepy", "Energetic", "Creative", "Focused"];
export let BRANDS: string[] = [];


export let PRODUCTS: Product[] = [];

/** Every product by id, the retired ones too, so an old order still reads right. */
let ALL = new Map<string, Product>();
export const byId = (id: string) => ALL.get(id)!;
export const findProduct = (id: string) => ALL.get(id);

/** A product's facts on one line, leaving out what it doesn't have. */
export const facts = (...parts: string[]) => parts.filter(Boolean).join(" · ");

/** The maker's name as cards and the bag show it. The house range goes without one: it's simply Val's. */
export const cardBrand = (p: Product) => (p.house_brand || /^copper ?state/i.test(p.brand) ? "" : p.brand);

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

export let TAX_RATE = 0; // adult-use cannabis in Phoenix, state to city, excise tax included (settings.json)
/** Percent of the discounted items charged as a service fee. */
export let SERVICE_FEE_PCT = 0;
/** Whether a real bank payment can be taken. While it can't, only orders a promo code makes free can be placed. */
export let BANK_CONNECTED = false;
/** Membership fees. */
export let PLANS: { name: string; perMonth: number; billed: string }[] = [];
/** Both plans cost $0 for now: their prices show crossed out at sign-up. */
export let MEMBERSHIP_FREE = false;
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

/** The most an order's products can come to, after discounts, before the service fee and tax. */
export let PRODUCTS_MAX = 0;

/** Why this can't be one order, or null: Arizona's adult-use (21+) limit (1 oz in total, no more than 5 g of
 *  it concentrate; vapes count as concentrate), then Val's own limit on `items`, the products' total after
 *  discounts. Same rule as the backend's shop.limit_problem, which decides. */
export function limitProblem(lines: { id: string; qty: number }[], items: number): string | null {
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
  if (items > PRODUCTS_MAX) return `It has ${money(items)} of products, and Val takes up to ${money(PRODUCTS_MAX).replace(".00", "")} of products per order.`;
  return null;
}
export let DELIVERY_SLOTS: Record<string, string[]> = { Today: [] };
export const money = (n: number) =>
  n.toLocaleString("en-US", { style: "currency", currency: "USD" });

export let PERSONA = { name: "", role: "" };

/** Subscribe & Save: any item repeats on its own schedule at an extra discount (replaces the monthly box). */
export let SUBSCRIBE: Subscribe = { pct: 0, weeks: [], default_weeks: 0 };
export const subscribePrice = (price: number, pct: number = SUBSCRIBE.pct) => Math.round(price * (100 - pct)) / 100;
export const everyLabel = (weeks: number) => (weeks === 1 ? "Every week" : `Every ${weeks} weeks`);

export let COMPLIANCE = {} as Compliance;
let PROFILES: Record<string, LabProfile> = {};
/** Menu-listed cannabinoids and terpenes for a product, if its menu page lists any. */
export const labProfile = (id: string): LabProfile | undefined => PROFILES[id];
let LIMITS: ShopData["limits"] = { total_grams: 0, concentrate_grams: 0, products_max: 0 };
let loaded: ShopData | null = null;

/** Fills every export above from the backend's data. Cheap to call again with the same object. */
export function setData(d: ShopData) {
  if (loaded === d) return;
  loaded = d;
  const { bundles, persona, settings, limits, compliance } = d;
  const catalog = d.catalog.filter((p) => !p.retired);
  PRODUCTS = catalog;
  ALL = new Map(d.catalog.map((p) => [p.id, p]));
  BRANDS = [...new Set(catalog.map((p) => p.brand))].sort();
  CATEGORIES = CATEGORY_NAMES.map((name) => ({ name, count: catalog.filter((x) => x.category === name).length }));
  BUNDLES = bundles;
  TAX_RATE = settings.tax_rate;
  SERVICE_FEE_PCT = settings.service_fee_pct;
  BANK_CONNECTED = settings.payments.bank_connected;
  PLANS = [
    { name: "Monthly", perMonth: settings.membership.monthly, billed: `$${settings.membership.monthly} billed each month. Cancel anytime.` },
    { name: "Yearly", perMonth: Math.round((settings.membership.yearly / 12) * 100) / 100, billed: `$${settings.membership.yearly} billed once a year.` },
  ];
  MEMBERSHIP_FREE = settings.membership.free === true;
  MEMBER_SAVE_PCT = catalog.length
    ? Math.round((catalog.reduce((s, p) => s + (1 - p.member_price / p.retail_price), 0) / catalog.length) * 100)
    : 0;
  BOX = settings.box;
  DELIVERY_SLOTS = settings.delivery_slots;
  PERSONA = persona;
  SUBSCRIBE = settings.subscribe;
  LIMITS = limits;
  PRODUCTS_MAX = limits.products_max;
  COMPLIANCE = compliance;
  PROFILES = d.profiles?.products ?? {};
}
