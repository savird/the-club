import type { Metadata } from "next";
import { Discounts } from "@/components/admin/Discounts";

export const metadata: Metadata = { title: "Discounts · Team console" };

export default function DiscountsPage() {
  return <Discounts />;
}
