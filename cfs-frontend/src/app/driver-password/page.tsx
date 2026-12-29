import type { Metadata } from "next";
import { SetDriverPassword } from "./SetDriverPassword";

export const metadata: Metadata = { title: "Set a driver’s password · Val", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default function DriverPasswordPage() {
  return <SetDriverPassword />;
}
