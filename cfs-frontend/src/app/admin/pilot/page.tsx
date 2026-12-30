import type { Metadata } from "next";
import { Pilot } from "@/components/admin/Pilot";

export const metadata: Metadata = { title: "Pilot · Team console" };

export default function PilotPage() {
  return <Pilot />;
}
