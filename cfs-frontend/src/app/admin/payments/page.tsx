import type { Metadata } from "next";
import { Payments } from "@/components/admin/Payments";

export const metadata: Metadata = { title: "Payments · Team console" };

export default function PaymentsPage() {
  return <Payments />;
}
