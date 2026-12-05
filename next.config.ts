import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  distDir: process.env.THRIVE_E2E === "1" ? ".next-e2e" :
    process.env.THRIVE_RELEASE_BUILD === "1" ? ".next-release" : ".next",
  allowedDevOrigins: ["127.0.0.1"],
  // The development debug stream cannot hydrate service-worker snapshots offline.
  experimental: process.env.EMAIL_DELIVERY === "file"
    ? { reactDebugChannel: false }
    : undefined,
  turbopack: {
    root: __dirname,
  },
};

export default nextConfig;
