import type { Metadata } from "next";
import { headers } from "next/headers";
import { adminState } from "@/lib/admin/session";
import { AdminShell } from "@/components/admin/Shell";

export const metadata: Metadata = { title: "Team console · Val", robots: { index: false, follow: false } };

/** Checked here, on the server: without a team sign-in (a customer's or driver's is no use) no admin page is sent. */
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const state = await adminState((await headers()).get("cookie") ?? "");
  return <AdminShell state={state}>{state === "in" ? children : null}</AdminShell>;
}
