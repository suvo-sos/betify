"use client";

import { useEffect, useMemo, useState } from "react";
import { getSyncedValue, initSyncedState, setSyncedValue } from "@/lib/app-state";
import { cn } from "@/lib/utils";

type LogoCacheEntry = { status: "ok" | "miss"; at: number };
const LOGO_CACHE_KEY = "stock-logo-cache-v1";
const LOGO_CACHE_TTL = 7 * 24 * 60 * 60 * 1000;
let memLogoCache: Record<string, LogoCacheEntry> | null = null;

// The cache is a small JSON map (domain -> { status, at }, bounded to
// 400 entries), so it syncs through the shared store like the other
// state: a device that already knows a domain's logo is a miss skips
// the probe. No image binaries are stored — only probe outcomes.
if (typeof window !== "undefined") {
  // D1 wins: drop the in-memory copy once the synced store loads, so
  // the next read picks up the cross-device cache.
  void initSyncedState().then(() => {
    memLogoCache = null;
  });
}

function readLogoCache(): Record<string, LogoCacheEntry> {
  if (memLogoCache) return memLogoCache;
  if (typeof window === "undefined") return {};
  try {
    const raw = getSyncedValue(LOGO_CACHE_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, LogoCacheEntry>) : {};
    memLogoCache = parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    memLogoCache = {};
  }
  return memLogoCache!;
}

function writeLogoCache(cache: Record<string, LogoCacheEntry>) {
  memLogoCache = cache;
  try {
    setSyncedValue(LOGO_CACHE_KEY, JSON.stringify(cache));
  } catch {
    // ignore quota/storage errors
  }
}

function getCachedLogo(domain: string): LogoCacheEntry | null {
  const cache = readLogoCache();
  const hit = cache[domain];
  if (!hit) return null;
  if (Date.now() - hit.at > LOGO_CACHE_TTL) return null;
  return hit;
}

function setCachedLogo(domain: string, status: "ok" | "miss") {
  const cache = { ...readLogoCache(), [domain]: { status, at: Date.now() } };
  // keep cache bounded
  const keys = Object.keys(cache);
  if (keys.length > 400) {
    keys.sort((a, b) => (cache[a].at || 0) - (cache[b].at || 0));
    for (const k of keys.slice(0, keys.length - 300)) delete cache[k];
  }
  writeLogoCache(cache);
}

function cleanDomain(domain?: string) {
  return (domain || "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\/.*$/, "");
}

// Domain resolution for stocks that arrive without one (Yahoo search
// results carry domain: ""). Logo.dev and Google favicon both need a
// domain, so without it the only source is the Yahoo name slug — which
// only matches ~40% of companies. Resolving the domain unlocks the
// full fallback chain. Results are cached per symbol in memory.
const domainBySymbol = new Map<string, string>();
const domainInflight = new Map<string, Promise<string>>();

function resolveDomain(symbol: string, name: string): Promise<string> {
  const key = (symbol || name || "").toUpperCase();
  if (!key) return Promise.resolve("");
  const cached = domainBySymbol.get(key);
  if (cached !== undefined) return Promise.resolve(cached);
  const inflight = domainInflight.get(key);
  if (inflight) return inflight;
  const p = (async () => {
    try {
      const qs = new URLSearchParams();
      if (symbol) qs.set("symbol", symbol);
      if (name) qs.set("name", name);
      const res = await fetch(`/api/stock-domain?${qs.toString()}`);
      const data = (await res.json().catch(() => null)) as { domain?: string; source?: string } | null;
      // Only trust the Yahoo profile website. Clearbit's autocomplete
      // guesses wrong for short/ambiguous names (Alphabet ->
      // alphabetagamer.com, Meta -> metacritic.com) and a wrong domain
      // shows the wrong company's logo — worse than no logo. The
      // name-based /api/logo fallback covers those cases instead.
      const domain = data?.source === "yahoo" && typeof data?.domain === "string"
        ? data.domain.trim().toLowerCase()
        : "";
      domainBySymbol.set(key, domain);
      return domain;
    } catch {
      domainBySymbol.set(key, "");
      return "";
    } finally {
      domainInflight.delete(key);
    }
  })();
  domainInflight.set(key, p);
  return p;
}
function yahooLogoSlugs(name: string): string[] {
  const words = (name || "").match(/[A-Za-z0-9]+/g) || [];
  if (words.length === 0) return [];
  const out: string[] = [];
  const first = words[0];
  if (first) out.push(first.toLowerCase());
  if (words.length > 1) {
    out.push(words.map((w) => w.toLowerCase()).join("-"));
  }
  return [...new Set(out)];
}

function logoUrls(domain?: string, name?: string): string[] {
  const d = cleanDomain(domain);
  // Yahoo first (clean PNGs) — it only needs the company name, not a
  // domain, so it works for Yahoo search results too (they carry
  // domain: "" until /api/stock-domain resolves it in the background).
  const yahoo = yahooLogoSlugs(name || "").map(
    (slug) => `https://s.yimg.com/lb/brands/100x100_${slug}.png`,
  );
  // No domain yet: Logo.dev can still search by company name.
  if (!d) return [...yahoo, `/api/logo?name=${encodeURIComponent(name || "")}&size=128`];
  const cached = getCachedLogo(d);
  if (cached?.status === "miss") {
    // A "miss" may predate the Yahoo source, so still try Yahoo first.
    return [...yahoo, `https://www.google.com/s2/favicons?domain=${encodeURIComponent(d)}&sz=128`];
  }
  // Yahoo, then Logo.dev, then Google favicon.
  return [
    ...yahoo,
    `/api/logo?domain=${encodeURIComponent(d)}&size=128`,
    `https://www.google.com/s2/favicons?domain=${encodeURIComponent(d)}&sz=128`,
  ];
}

function hashHue(input: string) {
  let h = 0;
  for (let i = 0; i < input.length; i++) h = (h * 31 + input.charCodeAt(i)) >>> 0;
  return h % 360;
}

export function StockLogo({
  symbol,
  name,
  domain,
  size = 32,
  className,
}: {
  symbol?: string;
  name: string;
  domain?: string;
  size?: number;
  className?: string;
}) {
  const propDomain = useMemo(() => cleanDomain(domain), [domain]);
  // If no domain was given, resolve one in the background so Logo.dev
  // and Google favicon become usable fallbacks (Yahoo alone only
  // matches ~40% of companies). While it resolves, the Yahoo name
  // slugs are already tried.
  const [resolvedDomain, setResolvedDomain] = useState(propDomain);
  useEffect(() => { setResolvedDomain(propDomain); }, [propDomain]);
  useEffect(() => {
    if (propDomain) return;
    let live = true;
    void resolveDomain(symbol || "", name).then((dd) => {
      if (live && dd) setResolvedDomain(dd);
    });
    return () => { live = false; };
  }, [propDomain, symbol, name]);

  const d = resolvedDomain;
  const urls = useMemo(() => logoUrls(d, name), [d, name]);
  const [urlIndex, setUrlIndex] = useState(0);
  useEffect(() => { setUrlIndex(0); }, [d, name]);

  const initials =
    name
      .replace(/[^A-Za-z0-9 ]/g, "")
      .split(" ")
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0])
      .join("")
      .toUpperCase() ||
    (symbol ? symbol.slice(0, 2).toUpperCase() : "?");

  const hue = hashHue(symbol || name || "X");
  const bg = `hsl(${hue} 62% 46%)`;
  const fg = "#ffffff";

  useEffect(() => {
    if (urlIndex >= urls.length && d) setCachedLogo(d, "miss");
  }, [urlIndex, urls.length, d]);

  if (urlIndex >= urls.length) {
    return (
      <span
        className={cn(
          "inline-flex shrink-0 items-center justify-center rounded-lg text-[14.3px] font-semibold shadow-sm ring-1 ring-black/5",
          className,
        )}
        style={{ width: size, height: size, backgroundColor: bg, color: fg }}
        aria-hidden
      >
        {initials}
      </span>
    );
  }

  const src = urls[urlIndex];

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={`${name} logo`}
      width={size}
      height={size}
      onLoad={() => { if (d) setCachedLogo(d, "ok"); }}
      onError={() => setUrlIndex((i) => i + 1)}
      draggable={false}
      onDragStart={(e) => e.preventDefault()}
      style={{ width: size, height: size }}
      className={cn("shrink-0 rounded-md bg-white object-contain p-0.5", className)}
    />
  );
}
