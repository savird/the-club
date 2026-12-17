import type { ReactNode } from "react";
import { ShopHeader } from "@/components/shop/ShopHeader";
import { SiteFooter } from "@/components/SiteChrome";

export default function ShopLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <div className="flex min-h-dvh flex-col">
        <ShopHeader />
        <div className="flex-1">{children}</div>
        <SiteFooter />
      </div>
    </>
  );
}
