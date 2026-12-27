import type { Metadata } from "next";
import { Team } from "@/components/admin/Team";

export const metadata: Metadata = { title: "Team · Team console" };

export default function TeamPage() {
  return <Team />;
}
