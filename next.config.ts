import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* Cache Components off: the Cloudflare Workers runtime cannot run them
     (its setTimeout implementation makes the homepage hang / throw 1101),
     and this app does not use `use cache` anywhere — the page is a client
     component shell and all data loads through /api routes. */
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    return [
      {
        // Service worker updates must propagate: never cache /sw.js.
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
        ],
      },
    ];
  },
};

export default nextConfig;
