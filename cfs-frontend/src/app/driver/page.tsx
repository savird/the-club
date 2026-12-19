import type { Metadata, Viewport } from "next";
import { DriverApp } from "@/components/driver/DriverApp";

export const metadata: Metadata = { title: "Driver · The Club", robots: { index: false, follow: false } };
export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover" };

export default function DriverPage() {
  return <DriverApp />;
}
