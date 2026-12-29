import type { Metadata, Viewport } from "next";
import { DriverApp } from "@/components/driver/DriverApp";
import "./driver.css";

export const metadata: Metadata = {
  title: "Val Driver",
  description: "For Val’s drivers.",
  robots: { index: false, follow: false },
  manifest: "/driver/manifest.webmanifest",
  icons: { icon: "/driver/icon-192.png", apple: "/driver/icon-192.png" },
  appleWebApp: { capable: true, title: "Val Driver", statusBarStyle: "default" },
};
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  interactiveWidget: "resizes-content",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#faf9f6" },
    { media: "(prefers-color-scheme: dark)", color: "#111111" },
  ],
};

/** The iPhone driver app (cfs-ios), screen for screen, for any phone's browser. */
export default function DriverPage() {
  return <DriverApp />;
}
