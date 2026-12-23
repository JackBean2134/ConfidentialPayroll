import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Static export: every page is a client component, so `next build` emits a self-contained
  // static site into `out/`, which is served by Cloudflare Workers static assets (wrangler.jsonc).
  output: "export",
  images: { unoptimized: true },
};

export default nextConfig;