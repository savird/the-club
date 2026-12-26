import type { Metadata } from "next";
import { OrderHours } from "@/components/admin/OrderHours";

export const metadata: Metadata = { title: "Order hours · Team console" };

export default function HoursPage() {
  return <OrderHours />;
}
