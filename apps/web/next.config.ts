import type { NextConfig } from "next";
import { fileURLToPath } from "node:url";

const nextConfig: NextConfig = {
  output: "standalone",
  // The web app imports the shared API client outside apps/web.
  turbopack: { root: fileURLToPath(new URL("../../", import.meta.url)) },
  allowedDevOrigins: [
    "**.run.app",
    "*.run.app",
  ],
};

export default nextConfig;
