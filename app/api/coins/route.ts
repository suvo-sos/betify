import { NextResponse } from "next/server";
import { COINS, type CoinQuote } from "@/lib/coins";

/**
 * GET /api/coins — live USD prices + 24h change for the Home Page coin
 * list. Uses Binance's free 24hr ticker endpoint (no key). Cached
 * in-memory for 30s so the list refreshes without hammering the API.
 * (CoinGecko was tried first but blocks Cloudflare Worker IPs.)
 */
let cache: { at: number; quotes: CoinQuote[] } | null = null;

export async function GET() {
  if (cache && Date.now() - cache.at < 30_000) {
    return NextResponse.json({ quotes: cache.quotes, cached: true });
  }
  try {
    const symbols = JSON.stringify(COINS.map((c) => c.binanceSymbol));
    const res = await fetch(
      `https://api.binance.com/api/v3/ticker/24hr?symbols=${encodeURIComponent(symbols)}`,
      { headers: { Accept: "application/json" }, next: { revalidate: 30 } }
    );
    if (!res.ok) throw new Error(`Binance ${res.status}`);
    const data = (await res.json()) as Array<{
      symbol?: string;
      lastPrice?: string;
      priceChangePercent?: string;
    }>;
    const bySymbol = new Map(data.map((d) => [d.symbol, d]));
    const quotes: CoinQuote[] = COINS.map((c) => {
      const d = bySymbol.get(c.binanceSymbol);
      const price = d?.lastPrice ? Number(d.lastPrice) : NaN;
      const change = d?.priceChangePercent ? Number(d.priceChangePercent) : NaN;
      return {
        symbol: c.symbol,
        name: c.name,
        iconUrl: c.iconUrl,
        price: Number.isFinite(price) ? price : null,
        change24h: Number.isFinite(change) ? change : null,
      };
    });
    cache = { at: Date.now(), quotes };
    return NextResponse.json({ quotes, cached: false });
  } catch (err) {
    console.error("coins fetch failed", err);
    if (cache) return NextResponse.json({ quotes: cache.quotes, cached: true });
    return NextResponse.json(
      {
        quotes: COINS.map((c) => ({
          symbol: c.symbol,
          name: c.name,
          iconUrl: c.iconUrl,
          price: null,
          change24h: null,
        })),
      },
      { status: 200 }
    );
  }
}
