import type { Metadata } from "next";
import { Drivers } from "@/components/admin/Drivers";

export const metadata: Metadata = { title: "Drivers · Team console" };

export default function DriversPage() {
  return <Drivers />;
}
