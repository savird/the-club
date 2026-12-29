import { Suspense } from "react";
import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { headers } from "next/headers";
import { AgeGate } from "@/components/AgeGate";
import { NavProgress } from "@/components/NavProgress";
import { SessionProvider } from "@/lib/session";
import { ShopProvider } from "@/components/shop/ShopState";
import { CartDrawer } from "@/components/shop/CartDrawer";
import { ConciergeDock } from "@/components/ConciergeDock";
import { DataProvider } from "@/lib/DataProvider";
import { browserData, loadData } from "@/lib/data-server";
import "./globals.css";

// Self-hosted variable fonts (Google Fonts, OFL) so they never depend on a network fetch.
const cormorant = localFont({
  src: [
    { path: "../fonts/cormorant-garamond-latin.woff2", style: "normal", weight: "300 700" },
    { path: "../fonts/cormorant-garamond-italic-latin.woff2", style: "italic", weight: "300 700" },
  ],
  variable: "--font-cormorant",
  display: "swap",
});
const inter = localFont({
  src: "../fonts/inter-latin.woff2",
  variable: "--font-inter",
  weight: "100 900",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Val · Members-only cannabis concierge",
  description: "Tell us what you want. We bring it to your door. Members only.",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  themeColor: "#faf9f6",
};

// Every page reads the shop's data from the backend at request time (it isn't reachable at build time).
export const dynamic = "force-dynamic";

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const fonts = `${cormorant.variable} ${inter.variable}`;
  // the page a phone opens to take ID photos: none of the shop, or its data, comes with it (middleware.ts)
  if ((await headers()).get("x-val-bare")) return <html lang="en" className={fonts}><body>{children}</body></html>;
  const data = await loadData();
  return (
    <html lang="en" suppressHydrationWarning className={fonts}>
      <body>
        <Suspense fallback={null}>
          <NavProgress />
        </Suspense>
        <DataProvider data={browserData(data)}>
          <SessionProvider>
            <ShopProvider>
              {children}
              <CartDrawer />
              <ConciergeDock />
            </ShopProvider>
          </SessionProvider>
        </DataProvider>
        <AgeGate />
      </body>
    </html>
  );
}
