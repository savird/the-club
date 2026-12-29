import type { Metadata } from "next";
import { Stock } from "@/components/admin/Stock";

export const metadata: Metadata = { title: "Stock · Team console" };

export default function StockPage() {
  return <Stock />;
}
