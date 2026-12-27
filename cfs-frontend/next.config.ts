import path from "node:path";
import { loadEnvConfig } from "@next/env";
import type { NextConfig } from "next";

// One shared .env.local at the repo root for the frontend and the backend. Locally only: on Vercel the
// variables come from the project settings (and real environment variables always win).
loadEnvConfig(path.resolve(__dirname, ".."), process.env.NODE_ENV !== "production");

const nextConfig: NextConfig = {
  devIndicators: false,
  // Live messages (WebSockets) go straight to the backend. On Vercel, vercel.json does this before the shop is asked.
  rewrites: async () => process.env.VERCEL ? [] : [{ source: "/api/live/:path*", destination: `${(process.env.NORA_AGENT_URL ?? "http://127.0.0.1:8100").replace(/\/+$/, "")}/api/live/:path*` }],
};

export default nextConfig;
