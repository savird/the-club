import type { Metadata } from "next";
import { headers } from "next/headers";
import { Tracking } from "./Tracking";

/**
 * Link previews (iMessage, SMS): when the tracking link is texted, the phone shows Val's
 * logo on black rather than whatever picture it finds on the page.
 */
export async function generateMetadata(): Promise<Metadata> {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3100";
  const proto = (h.get("x-forwarded-proto") ?? "http").split(",")[0];
  const title = "Track your order · Val";
  const description = "Your delivery from Val, step by step.";
  const image = { url: "/img/og/val.png", width: 1200, height: 630, alt: "Val" };
  return {
    title: "Order tracking · Val",
    referrer: "no-referrer", // the link can carry the order's key
    description,
    metadataBase: new URL(`${proto}://${host.split(",")[0]}`),
    openGraph: { title, description, siteName: "Val", type: "website", images: [image] },
    twitter: { card: "summary_large_image", title, description, images: [image.url] },
  };
}

export default async function OrderPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ k?: string }>; // k: the key in a texted link
}) {
  const { id } = await params;
  const { k } = await searchParams;
  return <Tracking id={id} k={typeof k === "string" ? k.slice(0, 40) : ""} />;
}
