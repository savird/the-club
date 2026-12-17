import path from "node:path";
import { loadEnvConfig } from "@next/env";
import type { NextConfig } from "next";

// One shared .env.local at the repo root for the frontend and the backend. Locally only: on Vercel the
// variables come from the project settings (and real environment variables always win).
loadEnvConfig(path.resolve(__dirname, ".."), process.env.NODE_ENV !== "production");

const nextConfig: NextConfig = {
  devIndicators: false,
};

export default nextConfig;
