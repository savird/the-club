import type { Metadata } from "next";
import ShopLayout from "./shop/layout";
import ShopTemplate from "./shop/template";
import { Storefront } from "./shop/Storefront";

export const metadata: Metadata = { title: "Val · Members-only cannabis delivery" };

/** The first page is the shop. The film landing page ("Your personal cannabis concierge") is at /welcome. */
export default function Home() {
  return (
    <ShopLayout>
      <ShopTemplate>
        <Storefront />
      </ShopTemplate>
    </ShopLayout>
  );
}
