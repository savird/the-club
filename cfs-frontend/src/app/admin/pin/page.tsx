import type { Metadata } from "next";
import { TextPin } from "@/components/admin/TextPin";

export const metadata: Metadata = { title: "Text PIN · Team console" };

export default function PinPage() {
  return <TextPin />;
}
