// Service worker for the Stock PWA: makes the app installable and keeps the
// app shell usable offline. Live data is never cached and never served stale.
//
// Strategy:
// - Same-origin static assets (`/_next/static/*`, `/icons/*`, `/logos/*`,
//   `/manifest.webmanifest`): cache-first, populated on first fetch.
// - Navigations: network-first, falling back to the precached app shell (`/`)
//   when offline, so the shell still opens with no connection.
// - `/api/*` (prices, news, D1 paper trading / alerts / layouts, AI): not
//   intercepted at all — network only. A failed API call fails instead of
//   returning a stale cached price or trade.
// - Everything else same-origin: left to the network (RSC payloads etc. are
//   never cached, so the UI can't go stale).
//
// Defensive by design: every cache operation is best-effort and wrapped so a
// service-worker error can never break the app itself. The IP lock in
// proxy.ts is unaffected — the worker only ever runs on a device that could
// already load the (locked) page, and `/api/my-ip` passes through untouched.

// Bump this when the fetch/caching strategy changes: activation deletes every
// older cache, which also evicts stale `/_next/static` chunks that would
// otherwise hydrate against fresh server HTML (a hydration mismatch).
const CACHE = "stock-v2";

// App shell precached on install. Added one by one (not `cache.addAll`): a
// single missing file — e.g. the manifest before it ships, or an icon —
// must not fail the whole precache. No `/favicon.ico`: the repo has none.
const SHELL = [
  "/",
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-512.png",
  "/icons/apple-touch-icon.png",
];

function isStaticAsset(pathname) {
  return (
    pathname.startsWith("/_next/static/") ||
    pathname.startsWith("/icons/") ||
    pathname.startsWith("/logos/") ||
    pathname === "/manifest.webmanifest"
  );
}

// Cache-first: serve from the cache when present, otherwise fetch and store
// a copy for next time. Only successful (2xx) responses are stored.
async function cacheFirst(request) {
  try {
    const cached = await caches.match(request);
    if (cached) return cached;
  } catch {
    // Cache read failed — fall through to the network.
  }
  const res = await fetch(request);
  try {
    if (res && res.ok) {
      const copy = res.clone();
      caches
        .open(CACHE)
        .then((cache) => cache.put(request, copy))
        .catch(() => undefined);
    }
  } catch {
    // Storing failed — the fetched response is still returned.
  }
  return res;
}

// Network-first for navigations: always try the live page first, and only
// fall back to the precached shell when the network is unreachable. The
// navigation response itself is never cached, so the shell can't go stale.
async function networkFirstNavigation(request) {
  try {
    return await fetch(request);
  } catch (err) {
    try {
      const shell = await caches.match("/");
      if (shell) return shell;
    } catch {
      // Fall through to rethrow the network error below.
    }
    throw err;
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      try {
        const cache = await caches.open(CACHE);
        await Promise.all(
          SHELL.map((url) => cache.add(url).catch(() => undefined)),
        );
      } catch {
        // Precaching is best-effort; the app works without it.
      }
      try {
        await self.skipWaiting();
      } catch {
        // Ignore — the new worker activates on the next navigation instead.
      }
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      try {
        const keys = await caches.keys();
        await Promise.all(
          keys
            .filter((key) => key !== CACHE)
            .map((key) => caches.delete(key).catch(() => undefined)),
        );
      } catch {
        // Old-cache cleanup is best-effort.
      }
      try {
        // Take control of open tabs so the new worker applies immediately.
        await self.clients.claim();
      } catch {
        // Ignore — clients pick the worker up on the next navigation.
      }
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  let url;
  try {
    url = new URL(event.request.url);
  } catch {
    return;
  }
  // Only same-origin GETs are ever handled; anything else (POSTs, D1/API
  // writes, cross-origin) goes straight to the network untouched.
  if (event.request.method !== "GET") return;
  if (url.origin !== self.location.origin) return;

  // Live data: network only. No respondWith, so nothing is cached and a
  // failed request fails rather than returning stale data.
  if (url.pathname.startsWith("/api/")) return;

  if (isStaticAsset(url.pathname)) {
    event.respondWith(cacheFirst(event.request));
    return;
  }

  if (event.request.mode === "navigate") {
    event.respondWith(networkFirstNavigation(event.request));
    return;
  }

  // Anything else (RSC payloads, etc.): leave to the network.
});
