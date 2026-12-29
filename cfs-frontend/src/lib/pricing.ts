import { BOX, SERVICE_FEE_PCT, SUBSCRIBE, TAX_RATE, byId, unitPrice } from "@/lib/data";

/*
 * What an order costs. The approved rule is in PRICING.md; the server does the same maths
 * (shop.order_totals) and its answer is the one that's charged.
 * Worked out in whole cents, half a cent rounding up, so the lines always add up to the total.
 */
type Qty = { id: string; qty: number };
const cents = (n: number) => Math.round(n * 100);
/** A percentage of an amount in cents. */
const pct = (c: number, p: number) => Math.floor((c * Math.round(p * 100) + 5000) / 10000);

/** The items: retail, then member price, then the box discount, then Subscribe & Save, each off what's left. */
export function itemTotals(lines: Qty[], subscribed = false) {
  let retail = 0;
  let base = 0;
  let bundle = 0; // what a bundle price takes off, already in `base`
  let count = 0;
  for (const l of lines) {
    const p = byId(l.id);
    retail += cents(p.retail_price) * l.qty;
    base += cents(unitPrice(p, l.qty)) * l.qty;
    bundle += (cents(p.member_price) - cents(unitPrice(p, l.qty))) * l.qty;
    count += l.qty;
  }
  const box = count >= BOX.size ? pct(base, BOX.pct) : 0;
  const subscribe = subscribed ? pct(base - box, SUBSCRIBE.pct) : 0;
  return { retail: retail / 100, base: base / 100, bundle: bundle / 100, box: box / 100, subscribe: subscribe / 100, items: (base - box - subscribe) / 100, count };
}

/** The whole order. `tip` is a percentage of the discounted items, or an amount. `off` is the percentage a promo code takes off; 100 makes it all $0. */
export function orderTotals(lines: Qty[], o: { subscribed?: boolean; tip: { pct: number } | { amount: number }; off?: number }) {
  const t = itemTotals(lines, o.subscribed);
  const items = cents(t.items);
  const promo = pct(items, o.off ?? 0);
  const due = items - promo;
  const free = o.off === 100;
  const fee = free ? 0 : pct(due, SERVICE_FEE_PCT);
  const tax = free ? 0 : pct(due, TAX_RATE * 100);
  const tip = free ? 0 : "pct" in o.tip ? pct(due, o.tip.pct) : cents(o.tip.amount);
  return { ...t, promo: promo / 100, fee: fee / 100, tip: tip / 100, tax: tax / 100, total: (due + fee + tip + tax) / 100 };
}
