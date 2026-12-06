import { NextResponse } from "next/server";
import { COINS, type CoinQuote } from "@/lib/coins";

/**
 * GET /api/coins — live USD prices + 24h change for the Home Page coin
 * list. Uses CoinGecko's free simple-price endpoint (no key). Cached
 * in-memory for 30s so the list refreshes without hammering the API.
 */
let cache: { at: number; quotes: CoinQuote[] } | null = null;

export async function GET() {
  if (cache && Date.now() - cache.at < 30_000) {
    return NextResponse.json({ quotes: cache.quotes, cached: true });
  }
  try {
    const ids = COINS.map((c) => c.coingeckoId).join(",");
    const res = await fetch(
      `https://api.coingecko.com/api/v3/simple/price?ids=${encodeURIComponent(ids)}&vs_currencies=usd&include_24hr_change=true`,
      { headers: { Accept: "application/json" }, next: { revalidate: 30 } }
    );
    if (!res.ok) throw new Error(`CoinGecko ${res.status}`);
    const data = (await res.json()) as Record<
      string,
      { usd?: number; usd_24h_change?: number }
    >;
    const quotes: CoinQuote[] = COINS.map((c) => {
      const d = data[c.coingeckoId];
      return {
        symbol: c.symbol,
        name: c.name,
        price: typeof d?.usd === "number" ? d.usd : null,
        change24h: typeof d?.usd_24h_change === "number" ? d.usd_24h_change : null,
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
          price: null,
          change24h: null,
        })),
      },
      { status: 200 }
    );
  }
}
