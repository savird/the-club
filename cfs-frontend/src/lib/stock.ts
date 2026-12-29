import type { Product } from "@/lib/data";

/**
 * What the shop says about a product's stock. Every card, page and filter asks here, so there is one
 * answer: the backend's getStock(), which GET /data puts on each product as `stock`.
 * The owner's rule: stock that can't be confirmed is shown as out of stock. That covers "unknown" and a
 * product that comes without `stock`. The product stays in the shop; it just can't be added or ordered.
 */
export type StockStatus = "in_stock" | "out_of_stock" | "unknown";

export const stockOf = (p: Product): StockStatus => p.stock?.status ?? "unknown";

/** Only what's confirmed in stock can be added or ordered. The server checks again when the order is placed. */
export const canAdd = (p: Product) => stockOf(p) === "in_stock";

export const stockLabel = (p: Product) => (canAdd(p) ? "In stock" : "Out of stock");

/** What can be bought first, then the rest, each in the order given. */
export const inStockFirst = (ps: Product[]) => [...ps.filter(canAdd), ...ps.filter((p) => !canAdd(p))];
