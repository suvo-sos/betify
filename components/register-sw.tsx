"use client";

import { useEffect } from "react";

export function RegisterSw() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;

    // The service worker caches `/_next/static/*` cache-first. In development
    // that serves stale JS chunks after a rebuild while the server sends the
    // fresh HTML, which React reports as a hydration mismatch (old attributes
    // on the client, new ones in the server markup). So: never register in
    // dev, and clean up any worker + caches left behind by an earlier session.
    if (process.env.NODE_ENV === "production") {
      navigator.serviceWorker.register("/sw.js").catch(() => undefined);
      return;
    }

    void (async () => {
      try {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((reg) => reg.unregister()));
        if (typeof caches === "undefined") return;
        const keys = await caches.keys();
        await Promise.all(keys.map((key) => caches.delete(key)));
      } catch {
        // Best-effort cleanup — the app works fine either way.
      }
    })();
  }, []);

  return null;
}
