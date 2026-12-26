import { Suspense } from "react";
import type { Metadata } from "next";
import { Calls } from "@/components/admin/Calls";

export const metadata: Metadata = { title: "Calls · Team console" };

export default function CallsPage() {
  return (
    <Suspense fallback={null}>
      <Calls />
    </Suspense>
  );
}
