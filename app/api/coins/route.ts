import { NextResponse } from "next/server";
import { COINS, type AddedCoin, type CoinQuote } from "@/lib/coins";
import { getChartSeries } from "@/lib/yahoo-server";

/**
 * GET /api/coins — live USD prices + 24h change for the Home Page coin
 * list. Uses Yahoo's chart API via the app's own yahoo-server (the one
 * price source that works from the Cloudflare Worker — CoinGecko blocks
 * Worker IPs, Binance is geo-blocked). One 5d/1d chart per coin: the
 * last close is the price, prevClose is yesterday's close for the 24h
 * change. Cached in-memory for 30s.
 *
 * Optional `?extra=` — a URL-encoded JSON array of AddedCoin
 * ({symbol, name, yahooSymbol}) the user added from the Home search bar.
 * Those get priced the same way (iconUrl is empty; the UI falls back to
 * a letter avatar). The cache key includes the extra symbols.
 */
const cache = new Map<string, { at: number; quotes: CoinQuote[] }>();

function parseExtra(req: Request): AddedCoin[] {
  try {
    const raw = new URL(req.url).searchParams.get("extra");
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (c): c is AddedCoin =>
        typeof c === "object" &&
        c !== null &&
        typeof (c as AddedCoin).symbol === "string" &&
        typeof (c as AddedCoin).name === "string" &&
        typeof (c as AddedCoin).yahooSymbol === "string"
    );
  } catch {
    return [];
  }
}

async function quoteFor(
  symbol: string,
  name: string,
  yahooSymbol: string,
  iconUrl: string
): Promise<CoinQuote> {
  try {
    const series = await getChartSeries(yahooSymbol, "5d", "1d");
    if (!series || series.candles.length === 0) {
      return { symbol, name, iconUrl, price: null, change24h: null };
    }
    const last = series.candles[series.candles.length - 1];
    const price = last.c;
    const prev = series.prevClose;
    const change24h =
      prev !== null && prev !== 0 ? ((price - prev) / prev) * 100 : null;
    return { symbol, name, iconUrl, price, change24h };
  } catch {
    return { symbol, name, iconUrl, price: null, change24h: null };
  }
}

export async function GET(req: Request) {
  const extra = parseExtra(req);
  const key = extra
    .map((c) => c.yahooSymbol)
    .sort()
    .join(",");
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < 30_000) {
    return NextResponse.json({ quotes: cached.quotes, cached: true });
  }
  try {
    const seen = new Set(COINS.map((c) => c.yahooSymbol));
    const all = [
      ...COINS.map((c) => ({
        symbol: c.symbol,
        name: c.name,
        yahooSymbol: c.yahooSymbol,
        iconUrl: c.iconUrl,
      })),
      ...extra
        .filter((c) => !seen.has(c.yahooSymbol))
        .map((c) => ({
          symbol: c.symbol,
          name: c.name,
          yahooSymbol: c.yahooSymbol,
          iconUrl: "",
        })),
    ];
    const quotes = await Promise.all(
      all.map((c) => quoteFor(c.symbol, c.name, c.yahooSymbol, c.iconUrl))
    );
    cache.set(key, { at: Date.now(), quotes });
    return NextResponse.json({ quotes, cached: false });
  } catch (err) {
    console.error("coins fetch failed", err);
    const hit = cache.get(key);
    if (hit) return NextResponse.json({ quotes: hit.quotes, cached: true });
    return NextResponse.json(
      {
        quotes: [
          ...COINS.map((c) => ({
            symbol: c.symbol,
            name: c.name,
            iconUrl: c.iconUrl,
            price: null,
            change24h: null,
          })),
          ...extra.map((c) => ({
            symbol: c.symbol,
            name: c.name,
            iconUrl: "",
            price: null,
            change24h: null,
          })),
        ],
      },
      { status: 200 }
    );
  }
}
