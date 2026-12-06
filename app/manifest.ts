import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Tiger Trade — Solana perps & prediction markets terminal",
    short_name: "Tiger Trade",
    description:
      "A Bloomberg-terminal-like stock workspace: dotted canvas, stocks from 🇺🇸 New York, 🇭🇰 Hong Kong, 🇨🇳 China and 🇮🇳 India, and a full-size chart.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "any",
    background_color: "#ffffff",
    theme_color: "#000000",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
