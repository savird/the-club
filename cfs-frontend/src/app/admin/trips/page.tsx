import { Suspense } from "react";
import type { Metadata } from "next";
import { TripReports } from "@/components/admin/TripReports";

export const metadata: Metadata = { title: "Trip reports · Team console" };

export default function TripReportsPage() {
  return (
    <Suspense fallback={null}>
      <TripReports />
    </Suspense>
  );
}
