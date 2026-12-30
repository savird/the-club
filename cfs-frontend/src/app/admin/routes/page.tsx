import type { Metadata } from "next";
import { Routes } from "@/components/admin/Routes";

export const metadata: Metadata = { title: "Routes · Team console" };

export default function RoutesPage() {
  return <Routes />;
}
