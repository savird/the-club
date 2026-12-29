import type { Product } from "@/lib/data";

/**
 * What the shop says about a product's stock. Every card, page and filter asks here, so there is one
 * answer: the backend's getStock(), which GET /data puts on each product as `stock`. A backend that doesn't send it
 * yet still has the catalog's own flag.
 */
export type StockStatus = "in_stock" | "out_of_stock" | "unknown";

export const stockOf = (p: Product): StockStatus =>
  p.stock ? p.stock.status : p.in_stock === true ? "in_stock" : p.in_stock === false ? "out_of_stock" : "unknown";

/** Anything not known to be out can go in the bag. An order is only taken once the server finds all of it in stock. */
export const canAdd = (p: Product) => stockOf(p) !== "out_of_stock";

export const STOCK_LABEL: Record<StockStatus, string> = {
  in_stock: "In stock",
  out_of_stock: "Out of stock",
  unknown: "Availability to be confirmed",
};
