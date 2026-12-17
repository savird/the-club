import { Suspense } from "react";
import type { Metadata } from "next";
import { Clients } from "@/components/admin/Clients";

export const metadata: Metadata = { title: "Clients · Team console" };

export default function ClientsPage() {
  return (
    <Suspense fallback={null}>
      <Clients />
    </Suspense>
  );
}
