import type { Metadata } from "next";
import { Deliveries } from "@/components/admin/Deliveries";

export const metadata: Metadata = { title: "Deliveries · Team console" };

export default function DeliveriesPage() {
  return <Deliveries />;
}
