// Server-only Yahoo/Stooq fetching. Runs in Next.js route handlers, where
// CORS does not apply (Yahoo sends no Access-Control-Allow-Origin header,
// so browser-direct fetches fail) and Yahoo direct works.
import { parseYahooChart, type Candle, type ChartSeries, type StockStats } from "./stats";
import { STOCKS, currencyForMarket, inferMarket, stockBySymbol, type Stock } from "./stocks";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

async function fetchJson(url: string, ms = 8000): Promise<unknown> {
  const ctrl = new AbortController();
  const id = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { "User-Agent": UA, Accept: "application/json" },
      cache: "no-store",
    });
    if (!res.ok) return null;
    return (await res.json()) as unknown;
  } catch {
    return null;
  } finally {
    clearTimeout(id);
  }
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

async function yahooChart(symbol: string, range: string, interval: string): Promise<ChartSeries | null> {
  for (const host of ["query2", "query1"]) {
    const json = await fetchJson(
      `https://${host}.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=${interval}&includePrePost=false`,
    );
    if (json) {
      const parsed = parseYahooChart(json);
      if (parsed) return parsed;
    }
  }
  return null;
}

async function stooqSeries(symbol: string): Promise<ChartSeries | null> {
  if (symbol.startsWith("^")) return null;
  const ctrl = new AbortController();
  const id = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(`https://stooq.com/q/d/l/?s=${encodeURIComponent(symbol.toLowerCase())}&i=d`, {
      signal: ctrl.signal,
      headers: { "User-Agent": UA },
      cache: "no-store",
    });
    if (!res.ok) return null;
    const text = await res.text();
    // Stooq sometimes returns a bot-check HTML page instead of CSV.
    if (!text.trimStart().startsWith("Date,")) return null;
    const candles: Candle[] = [];
    for (const line of text.trim().split("\n").slice(1)) {
      const [date, o, h, l, c, v] = line.split(",");
      const close = parseFloat(c);
      if (!date || !Number.isFinite(close)) continue;
      candles.push({
        t: new Date(`${date}T00:00:00Z`).getTime(),
        o: parseFloat(o) || close,
        h: parseFloat(h) || close,
        l: parseFloat(l) || close,
        c: close,
        v: parseFloat(v) || 0,
      });
    }
    if (candles.length === 0) return null;
    return {
      candles,
      prevClose: candles.length > 1 ? candles[candles.length - 2].c : null,
      currency: "USD",
      source: "stooq",
    };
  } catch {
    return null;
  } finally {
    clearTimeout(id);
  }
}

import { getCloudflareContext } from "@opennextjs/cloudflare";

/**
 * Minimal KV surface. @cloudflare/workers-types is not installed, so the
 * types we need are defined here instead of imported.
 */
export interface KVNamespace {
  get(key: string, type: "json"): Promise<unknown>;
  put(key: string, value: string, opts?: { expirationTtl?: number }): Promise<void>;
}

/**
 * Returns the KV binding, or null when there is none — e.g. plain
 * `next dev`, which has no Cloudflare context at all.
 */
export function getKv(): KVNamespace | null {
  try {
    const ctx = getCloudflareContext();
    const kv = (ctx.env as unknown as { CACHE?: KVNamespace }).CACHE;
    return kv ?? null;
  } catch {
    return null;
  }
}

// Shared cache for Yahoo data so repeat loads don't hammer Yahoo and don't
// re-fetch per device. In-memory Map is the fast first check; KV is the
// shared store across Worker instances and devices (survives cold starts).
// Without a KV binding (plain `next dev`) the Map is all there is.
const cache = new Map<string, { at: number; data: unknown }>();
async function cached<T>(key: string, ttlMs: number): Promise<T | null> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.data as T;
  const kv = getKv();
  if (kv) {
    try {
      const val = (await kv.get(key, "json")) as T | null;
      if (val != null) {
        if (cache.size > 200) cache.clear();
        cache.set(key, { at: Date.now(), data: val });
        return val;
      }
    } catch {
      // KV read failure is not fatal — fall through to a fresh fetch.
    }
  }
  return null;
}
async function setCache(key: string, data: unknown, ttlMs: number) {
  if (cache.size > 200) cache.clear();
  cache.set(key, { at: Date.now(), data });
  const kv = getKv();
  if (kv) {
    try {
      await kv.put(key, JSON.stringify(data), { expirationTtl: Math.max(60, Math.round(ttlMs / 1000)) });
    } catch {
      // KV write failure is not fatal — the in-memory entry still serves.
    }
  }
}

type YahooSearchQuote = {
  symbol?: string;
  shortname?: string;
  longname?: string;
  exchange?: string;
  exchDisp?: string;
  quoteType?: string;
  typeDisp?: string;
};

/**
 * Live Yahoo Finance search, server-side only. Yahoo's search index covers
 * tens of thousands of tickers worldwide (all major exchanges), far beyond
 * the bundled 77-ticker list. No API key needed. Returns null when Yahoo
 * blocks / rate-limits the request — callers must fall back to the local
 * list instead of inventing tickers.
 */
export async function searchYahoo(query: string, limit = 20): Promise<Stock[] | null> {
  const q = query.trim();
  if (!q) return [];
  const key = `search:${q.toLowerCase()}:${limit}`;
  const hit = await cached<Stock[]>(key, 300_000);
  if (hit) return hit;
  const url = `https://query2.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=${limit}&newsCount=0&enableFuzzyQuery=false`;
  const json = (await fetchJson(url, 5000)) as { quotes?: YahooSearchQuote[] } | null;
  if (!json?.quotes) {
    // One retry on the other host before giving up.
    const retry = (await fetchJson(
      `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=${limit}&newsCount=0&enableFuzzyQuery=false`,
      5000,
    )) as { quotes?: YahooSearchQuote[] } | null;
    if (!retry?.quotes) return null;
    return finishSearch(retry.quotes, key, limit);
  }
  return finishSearch(json.quotes, key, limit);
}

async function finishSearch(quotes: YahooSearchQuote[], key: string, limit: number): Promise<Stock[]> {
  const seen = new Set<string>();
  const results: Stock[] = [];
  for (const quote of quotes) {
    const symbol = (quote.symbol ?? "").trim();
    if (!symbol || seen.has(symbol)) continue;
    // Stocks, ETFs and indices only — no funds, futures, currencies, crypto.
    if (quote.quoteType && !["EQUITY", "ETF", "INDEX"].includes(quote.quoteType)) continue;
    const name = (quote.longname ?? quote.shortname ?? symbol).trim();
    const exchange = (quote.exchDisp ?? quote.exchange ?? "").trim() || "—";
    const market = inferMarket(quote.exchange ?? "", quote.exchDisp ?? "", quote.quoteType ?? "");
    seen.add(symbol);
    results.push({
      symbol,
      name,
      exchange,
      market,
      currency: currencyForMarket(market),
      domain: "",
    });
    if (results.length >= limit) break;
  }
  await setCache(key, results, 300_000);
  return results;
}

export type CryptoSearchResult = { symbol: string; name: string };

/**
 * Live crypto search, server-side only. The stock search above deliberately
 * drops CRYPTOCURRENCY quotes, so coin search needs its own path: Yahoo's
 * index covers thousands of coins and returns the USD pair (BTC-USD,
 * DOGE-USD, …) with the coin's name. USD pairs only — /api/coins prices
 * symbols through Yahoo's chart API, and non-USD pairs would quote in the
 * wrong currency. Returns null when Yahoo blocks/rate-limits, so callers
 * fall back to the bundled COINS list instead of inventing tickers.
 */
export async function searchYahooCrypto(query: string, limit = 20): Promise<CryptoSearchResult[] | null> {
  const q = query.trim();
  if (!q) return [];
  const key = `crypto-search:${q.toLowerCase()}:${limit}`;
  const hit = await cached<CryptoSearchResult[]>(key, 300_000);
  if (hit) return hit;
  // Ask for extra quotes: Yahoo interleaves non-USD pairs (DOGE-EUR,
  // DOGE-INR) and non-crypto hits, which the filter below drops.
  const want = Math.min(limit * 3, 60);
  const url = `https://query2.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=${want}&newsCount=0&enableFuzzyQuery=false`;
  const json = (await fetchJson(url, 5000)) as { quotes?: YahooSearchQuote[] } | null;
  if (!json?.quotes) {
    const retry = (await fetchJson(
      `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=${want}&newsCount=0&enableFuzzyQuery=false`,
      5000,
    )) as { quotes?: YahooSearchQuote[] } | null;
    if (!retry?.quotes) return null;
    return finishCryptoSearch(retry.quotes, key, limit);
  }
  return finishCryptoSearch(json.quotes, key, limit);
}

async function finishCryptoSearch(
  quotes: YahooSearchQuote[],
  key: string,
  limit: number,
): Promise<CryptoSearchResult[]> {
  const seen = new Set<string>();
  const results: CryptoSearchResult[] = [];
  for (const quote of quotes) {
    const symbol = (quote.symbol ?? "").trim();
    if (!symbol || seen.has(symbol)) continue;
    if (quote.quoteType !== "CRYPTOCURRENCY") continue;
    if (!symbol.endsWith("-USD")) continue;
    // Yahoo's longname is "Dogecoin USD" — drop the trailing currency tag.
    const name = (quote.longname ?? quote.shortname ?? symbol)
      .replace(/\s+USD$/i, "")
      .trim();
    seen.add(symbol);
    results.push({ symbol, name: name || symbol });
    if (results.length >= limit) break;
  }
  await setCache(key, results, 300_000);
  return results;
}

export type QuoteSummary = Record<string, unknown>;

const SUMMARY_GROUPS = [
  "assetProfile,defaultKeyStatistics,summaryDetail,price",
  "calendarEvents,earnings,recommendationTrend",
  "institutionOwnership,insiderTransactions,majorHoldersBreakdown",
  "incomeStatementHistoryQuarterly,incomeStatementHistory,financialData,balanceSheetHistory,cashflowStatementHistory",
];

/**
 * Yahoo quoteSummary, server-side only (the v10 endpoint blocks some
 * requests even server-side, so each module group is fetched separately
 * and the results merged — a group that fails just leaves its panels
 * unavailable instead of killing the whole response). No API key needed.
 * Returns null when every group fails; callers show honest unavailable
 * states instead of inventing numbers.
 */
export async function getQuoteSummary(symbol: string): Promise<QuoteSummary | null> {
  const key = `summary:${symbol}`;
  const hit = await cached<QuoteSummary>(key, 60_000);
  if (hit) return hit;
  const merged: QuoteSummary = {};
  let ok = false;
  for (const host of ["query2", "query1"]) {
    for (const modules of SUMMARY_GROUPS) {
      const json = (await fetchJson(
        `https://${host}.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(symbol)}?modules=${modules}`,
      )) as { quoteSummary?: { result?: QuoteSummary[] } } | null;
      const result = json?.quoteSummary?.result?.[0];
      if (result) {
        ok = true;
        Object.assign(merged, result);
      }
    }
    if (ok) break;
  }
  if (!ok) return null;
  await setCache(key, merged, 60_000);
  return merged;
}

export async function getChartSeries(symbol: string, range = "1y", interval = "1d"): Promise<ChartSeries | null> {
  const key = `chart:${symbol}:${range}:${interval}`;
  const hit = await cached<ChartSeries>(key, 60_000);
  if (hit) return hit;
  const yahoo = await yahooChart(symbol, range, interval);
  if (yahoo) {
    await setCache(key, yahoo, 60_000);
    return yahoo;
  }
  const stooq = await stooqSeries(symbol);
  if (stooq) {
    await setCache(key, stooq, 60_000);
    return stooq;
  }
  return null;
}

export async function getStats(symbol: string, currencyFallback = "USD"): Promise<StockStats | null> {
  const key = `stats:${symbol}`;
  const hit = await cached<StockStats>(key, 60_000);
  if (hit) return hit;
  const series = (await yahooChart(symbol, "1mo", "1d")) ?? (await stooqSeries(symbol));
  if (!series || series.candles.length === 0) return null;
  const last = series.candles[series.candles.length - 1];
  const prevClose = series.prevClose ?? last.c;
  let week52Low = last.l;
  let week52High = last.h;
  const year = await yahooChart(symbol, "1y", "1d");
  if (year && year.candles.length > 0) {
    week52Low = Math.min(...year.candles.map((c) => c.l));
    week52High = Math.max(...year.candles.map((c) => c.h));
  }
  // Valuation, best effort.
  let marketCap: number | null = null;
  let pe: number | null = null;
  const v7 = (await fetchJson(
    `https://query2.finance.yahoo.com/v7/finance/quote?symbols=${encodeURIComponent(symbol)}`,
  )) as { quoteResponse?: { result?: Array<Record<string, unknown>> } } | null;
  const q = v7?.quoteResponse?.result?.[0];
  if (q) {
    marketCap = num(q.marketCap) ?? marketCap;
    pe = num(q.trailingPE) ?? pe;
  }
  if (marketCap == null || pe == null) {
    const v10 = (await fetchJson(
      `https://query2.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(symbol)}?modules=defaultKeyStatistics,summaryDetail`,
    )) as {
      quoteSummary?: {
        result?: Array<{
          defaultKeyStatistics?: { enterpriseValue?: { raw?: number }; trailingPE?: { raw?: number } };
          summaryDetail?: { marketCap?: { raw?: number } };
        }>;
      };
    } | null;
    const r = v10?.quoteSummary?.result?.[0];
    if (r) {
      marketCap = r.defaultKeyStatistics?.enterpriseValue?.raw ?? r.summaryDetail?.marketCap?.raw ?? marketCap;
      pe = r.defaultKeyStatistics?.trailingPE?.raw ?? pe;
    }
  }
  const volumes = series.candles.map((c) => c.v).filter((v) => v > 0);
  const stats: StockStats = {
    symbol,
    price: last.c,
    prevClose,
    open: last.o,
    dayLow: last.l,
    dayHigh: last.h,
    week52Low,
    week52High,
    volume: last.v || null,
    avgVolume: volumes.length ? Math.round(volumes.reduce((a, b) => a + b, 0) / volumes.length) : null,
    marketCap,
    pe,
    currency: series.currency || currencyFallback,
  };
  await setCache(key, stats, 60_000);
  return stats;
}

export type NewsItem = {
  title: string;
  link: string;
  publisher: string;
  publishedAt: number | null;
};

function decodeXml(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

async function getGoogleNews(query: string, limit: number, edition?: string): Promise<NewsItem[]> {
  const { hl, gl, ceid } = GOOGLE_NEWS_EDITIONS[edition || "usa"] || GOOGLE_NEWS_EDITIONS.usa;
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=${hl}&gl=${gl}&ceid=${ceid}`;
  try {
    const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return [];
    const xml = await res.text();
    const items: NewsItem[] = [];
    const itemBlocks = xml.match(/<item>([\s\S]*?)<\/item>/g) || [];
    for (const block of itemBlocks) {
      const title = decodeXml((block.match(/<title>([\s\S]*?)<\/title>/)?.[1] || "").trim());
      const link = decodeXml((block.match(/<link>([\s\S]*?)<\/link>/)?.[1] || "").trim());
      const pubDate = decodeXml((block.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1] || "").trim());
      const source = decodeXml((block.match(/<source[^>]*>([\s\S]*?)<\/source>/)?.[1] || "").trim());
      if (!title || !link) continue;
      // Drop stock-price/listing pages, not real articles — Google News
      // returns these when the query is a ticker, and they pollute the wire.
      if (/share price today|stock price, news, quote|latest stock news and headlines|live chart and news|stock price today|charts, data (&|and) news/i.test(title)) continue;
      const ts = pubDate ? Date.parse(pubDate) : NaN;
      items.push({ title, link, publisher: source || "Google News", publishedAt: Number.isFinite(ts) ? ts : null });
      if (items.length >= limit) break;
    }
    return items;
  } catch {
    return [];
  }
}

async function getYahooNews(symbol: string, limit: number): Promise<NewsItem[] | null> {
  const url = `https://query2.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(symbol)}&quotesCount=0&newsCount=${limit}&enableFuzzyQuery=false`;
  const json = (await fetchJson(url, 6000)) as { news?: Array<Record<string, unknown>> } | null;
  let items = json?.news;
  if (!items) {
    const retry = (await fetchJson(
      `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(symbol)}&quotesCount=0&newsCount=${limit}&enableFuzzyQuery=false`,
      6000,
    )) as { news?: Array<Record<string, unknown>> } | null;
    items = retry?.news;
  }
  if (!items) return null;
  const out: NewsItem[] = [];
  for (const n of items) {
    const title = typeof n.title === "string" ? n.title.trim() : "";
    const link = typeof n.link === "string" ? n.link : "";
    if (!title || !link) continue;
    const publisher = typeof n.publisher === "string" ? n.publisher : "";
    const ts = typeof n.providerPublishTime === "number" ? n.providerPublishTime * 1000 : null;
    out.push({ title, link, publisher, publishedAt: ts });
  }
  return out;
}

// Google News is searched by company name when one is given, not by
// ticker — a ticker query returns stock-price/listing pages, a name
// query returns real articles about that company. Yahoo is searched by
// symbol (it handles tickers and indices). When strict is true (a single
// stock's news), Yahoo's feed is filtered to items that actually mention
// the company or the symbol — its search feed is loose and returns
// general market news otherwise. The wire (region/industry) stays
// non-strict, because broad market news is what a wire is for.
// Google News country editions, keyed by the News wire region. The wire
// used to fetch every region from the US edition (hl=en-US&gl=US), so an
// "India" wire still returned US-flavoured stories about those companies.
export const GOOGLE_NEWS_EDITIONS: Record<string, { hl: string; gl: string; ceid: string }> = {
  india: { hl: "en-IN", gl: "IN", ceid: "IN:en" },
  usa: { hl: "en-US", gl: "US", ceid: "US:en" },
  hongkong: { hl: "en-HK", gl: "HK", ceid: "HK:en" },
  china: { hl: "en-CN", gl: "CN", ceid: "CN:en" },
};

export async function getNews(symbol: string, limit = 12, name?: string, strict = false, edition?: string): Promise<NewsItem[] | null> {
  // The cache key must include name + strict + edition: a loose wire fetch
  // and a strict per-stock fetch for the same symbol are different results,
  // and an India-edition fetch must not serve cached US-edition results.
  const key = `news:${symbol}:${limit}:${strict ? "strict" : "all"}:${name || ""}:${edition || "usa"}`;
  const hit = await cached<NewsItem[]>(key, 300_000);
  if (hit) return hit;

  const [yahoo, google] = await Promise.all([
    getYahooNews(symbol, limit),
    getGoogleNews(name || symbol, limit, edition),
  ]);

  let yahooItems = yahoo ?? [];
  if (strict && name) {
    const needle = name.toLowerCase();
    const sym = symbol.toLowerCase();
    yahooItems = yahooItems.filter((n) => {
      const hay = `${n.title} ${n.publisher}`.toLowerCase();
      return hay.includes(needle) || hay.includes(sym);
    });
  }

  const merged: NewsItem[] = [];
  const seen = new Set<string>();
  const push = (item: NewsItem) => {
    const k = item.link || item.title.toLowerCase();
    if (seen.has(k)) return;
    seen.add(k);
    merged.push(item);
  };
  for (const item of yahooItems) push(item);
  for (const item of google) push(item);

  if (yahoo === null && google.length === 0) return null;
  merged.sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0));
  const out = merged.slice(0, limit);
  await setCache(key, out, 300_000);
  return out;
}

export async function getCompetitors(symbol: string, limit = 10): Promise<Stock[] | null> {
  const key = `competitors:${symbol}:${limit}`;
  const hit = await cached<Stock[]>(key, 300_000);
  if (hit) return hit;

  const upper = symbol.toUpperCase();
  const base = stockBySymbol(upper);
  const sector = base?.sector || "";
  // Same-sector peers from the bundled list are the reliable source:
  // they are real business competitors (same industry). Yahoo's
  // recommendations are "people also viewed" and routinely return the
  // wrong industry (e.g. Tata Steel / Tata Power / Infosys / SBI for
  // Tata Motors) just because they share a group name or a market.
  const sectorPeers = sector
    ? STOCKS.filter((s) => s.symbol.toUpperCase() !== upper && s.sector === sector && s.market !== "Index")
    : [];
  // Prefer same-market peers within the sector, then other markets.
  const orderedPeers = sectorPeers.sort((a, b) => {
    const am = base ? (a.market === base.market ? 0 : 1) : 0;
    const bm = base ? (b.market === base.market ? 0 : 1) : 0;
    return am - bm;
  });

  let symbols: string[] = [];
  for (const host of ["query2", "query1"]) {
    const json = (await fetchJson(
      `https://${host}.finance.yahoo.com/v6/finance/recommendationsbysymbol/${encodeURIComponent(symbol)}`,
      6000,
    )) as { finance?: { result?: Array<{ recommendedSymbols?: Array<{ symbol?: string }> }> } } | null;
    const recs = json?.finance?.result?.[0]?.recommendedSymbols;
    if (Array.isArray(recs) && recs.length > 0) {
      symbols = recs
        .map((r) => (typeof r.symbol === "string" ? r.symbol.trim().toUpperCase() : ""))
        .filter((s) => s && s !== upper);
      break;
    }
  }

  let out: Stock[] = [];
  if (symbols.length > 0) {
    const quoteJson = (await fetchJson(
      `https://query1.finance.yahoo.com/v7/finance/quote?symbols=${encodeURIComponent(symbols.join(","))}`,
      6000,
    )) as { quoteResponse?: { result?: Array<Record<string, unknown>> } } | null;
    const quotes = quoteJson?.quoteResponse?.result ?? [];
    const bySymbol = new Map<string, Record<string, unknown>>();
    for (const q of quotes) {
      const sym = typeof q.symbol === "string" ? q.symbol.toUpperCase() : "";
      if (sym) bySymbol.set(sym, q);
    }
    out = symbols.map((sym) => {
      const q = bySymbol.get(sym);
      const local = stockBySymbol(sym);
      const name = (typeof q?.shortName === "string" && q.shortName) || (typeof q?.longName === "string" && q.longName) || local?.name || sym;
      const exchange = (typeof q?.fullExchangeName === "string" && q.fullExchangeName) || (typeof q?.exchange === "string" && q.exchange) || local?.exchange || "—";
      const currency = (typeof q?.currency === "string" && q.currency) || local?.currency || "USD";
      const quoteType = typeof q?.quoteType === "string" ? q.quoteType : "";
      const rawExchange = typeof q?.exchange === "string" ? q.exchange : "";
      const market = local?.market || inferMarket(rawExchange || exchange, exchange, quoteType);
      return {
        symbol: sym,
        name,
        exchange,
        market,
        currency: currency || currencyForMarket(market),
        domain: local?.domain || "",
        sector: local?.sector,
      };
    });
    // Drop Yahoo recommendations that are in a different sector than the
    // base stock (when both sectors are known). A same-group name or a
    // shared market does not make a competitor.
    if (sector) {
      out = out.filter((s) => !s.sector || s.sector === sector);
    }
  }

  // Same-sector bundled peers first, then the (sector-filtered) Yahoo
  // recommendations to fill any remaining slots.
  const seen = new Set<string>(orderedPeers.map((s) => s.symbol.toUpperCase()));
  const merged: Stock[] = [...orderedPeers];
  for (const s of out) {
    if (merged.length >= limit) break;
    if (seen.has(s.symbol.toUpperCase())) continue;
    seen.add(s.symbol.toUpperCase());
    merged.push(s);
  }
  out = merged.slice(0, limit);

  if (out.length === 0) {
    const market = base?.market ?? inferMarket("", "", "");
    const peers = STOCKS.filter((s) => s.symbol.toUpperCase() !== upper && (base ? s.market === market : true))
      .filter((s) => s.market !== "Index")
      .slice(0, limit);
    out = peers;
  }

  if (out.length === 0) return null;
  await setCache(key, out, 300_000);
  return out;
}
