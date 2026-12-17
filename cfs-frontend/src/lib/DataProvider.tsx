"use client";
// Hands the shop's data (fetched from the backend by the root layout) to the browser's copy of
// lib/data.ts. It runs during render, before any child, so children can read the data right away.
import type { ReactNode } from "react";
import { setData, type ShopData } from "@/lib/data";

export function DataProvider({ data, children }: { data: ShopData; children: ReactNode }) {
  setData(data);
  return children;
}
