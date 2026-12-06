import { NextResponse } from "next/server";
import { getChartSeries } from "@/lib/yahoo-server";
import { stockBySymbol } from "@/lib/stocks";

export type MoverItem = {
  symbol: string;
  name: string;
  price: number;
  change: number;
  changePct: number;
};

export type MoverList = {
  gainers: MoverItem[];
  losers: MoverItem[];
  mostActive: MoverItem[];
  /** "screener" = Yahoo's predefined screener; "watchlist" = computed from a
   *  curated liquid watchlist via the v8 chart endpoint (screener unreachable). */
  source: "screener" | "watchlist";
};

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

const SCR_IDS = ["day_gainers", "day_losers", "most_actives"] as const;

// Liquid names used ONLY as a fallback universe when Yahoo's predefined
// screener endpoint is unreachable. Movers are computed from real quotes;
// the universe is smaller than the full market, never invented numbers.
const US_WATCHLIST = [
  "AAPL", "MSFT", "NVDA", "AMZN", "GOOGL", "META", "TSLA", "AMD", "NFLX",
  "AVGO", "PLTR", "JPM", "V", "MA", "UNH", "XOM", "LLY", "COST", "WMT",
  "HD", "PG", "JNJ", "BAC", "ORCL", "CRM", "ADBE", "QQQ", "SPY", "DIA",
];
const IN_WATCHLIST = [
  "RELIANCE.NS", "TCS.NS", "INFY.NS", "HDFCBANK.NS", "ICICIBANK.NS",
  "SBIN.NS", "TATAMOTORS.NS", "TATASTEEL.NS", "HINDUNILVR.NS", "ITC.NS",
  "KOTAKBANK.NS", "AXISBANK.NS", "BAJFINANCE.NS", "MARUTI.NS",
  "SUNPHARMA.NS", "LT.NS", "HCLTECH.NS", "WIPRO.NS", "POWERGRID.NS",
  "NTPC.NS",
];

type Region = "US" | "IN";

function rawNum(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (v && typeof v === "object") {
    const r = (v as { raw?: unknown }).raw;
    if (typeof r === "number" && Number.isFinite(r)) return r;
  }
  return null;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

type ScreenerQuote = Record<string, unknown>;

/**
 * Yahoo's predefined screener. NOTE (verified 1 Dec 2026): this endpoint
 * returns a Yahoo-side 502 ("Could Not Connect" sad-panda page) from this
 * environment on both query1 and query2, with or without a crumb/cookie,
 * while the v8 chart endpoint on the same hosts returns 200. The route
 * still tries it first on every request; only when it fails does it fall
 * back to the watchlist computation below.
 */
async function fetchScreener(region: Region): Promise<MoverList | null> {
  const params = `formatted=true&lang=en-US&region=${region}&scrIds=${SCR_IDS.join(",")}&count=10`;
  for (const host of ["query2", "query1"]) {
    try {
      const res = await fetch(
        `https://${host}.finance.yahoo.com/v1/finance/screener/predefined/screener?${params}`,
        {
          headers: { "User-Agent": UA, Accept: "application/json" },
          signal: AbortSignal.timeout(8000),
          cache: "no-store",
        },
      );
      if (!res.ok) continue;
      const json = (await res.json()) as {
        finance?: { result?: Array<{ id?: string; quotes?: ScreenerQuote[] }> };
      };
      const results = json?.finance?.result;
      if (!Array.isArray(results)) continue;
      const byId = new Map<string, ScreenerQuote[]>();
      for (const r of results) {
        if (typeof r.id === "string") byId.set(r.id, Array.isArray(r.quotes) ? r.quotes : []);
      }
      const map = (id: string): MoverItem[] => {
        const out: MoverItem[] = [];
        for (const q of byId.get(id) ?? []) {
          const symbol = str(q.symbol).trim();
          const price = rawNum(q.regularMarketPrice);
          const change = rawNum(q.regularMarketChange);
          const changePct = rawNum(q.regularMarketChangePercent);
          if (!symbol || price == null || change == null || changePct == null) continue;
          out.push({
            symbol,
            name: str(q.shortName) || str(q.longName) || symbol,
            price,
            change,
            changePct,
          });
        }
        return out;
      };
      // A scrId missing from the response yields an empty array, never faked.
      return {
        gainers: map("day_gainers"),
        losers: map("day_losers"),
        mostActive: map("most_actives"),
        source: "screener",
      };
    } catch {
      continue;
    }
  }
  return null;
}

/** Fallback: real day change/volume from the v8 chart endpoint (proven 200). */
async function fetchWatchlist(region: Region): Promise<MoverList | null> {
  const symbols = region === "US" ? US_WATCHLIST : IN_WATCHLIST;
  const settled = await Promise.allSettled(symbols.map((s) => getChartSeries(s, "5d", "1d")));
  type Scored = MoverItem & { volume: number };
  const items: Scored[] = [];
  settled.forEach((r, i) => {
    if (r.status !== "fulfilled" || !r.value) return;
    const candles = r.value.candles;
    if (candles.length === 0) return;
    const last = candles[candles.length - 1];
    const prevClose =
      r.value.prevClose ?? (candles.length > 1 ? candles[candles.length - 2].c : null);
    if (prevClose == null || prevClose === 0) return;
    const sym = symbols[i];
    items.push({
      symbol: sym,
      name: stockBySymbol(sym)?.name ?? sym,
      price: last.c,
      change: last.c - prevClose,
      changePct: ((last.c - prevClose) / prevClose) * 100,
      volume: last.v || 0,
    });
  });
  if (items.length === 0) return null;
  const strip = (m: Scored): MoverItem => ({
    symbol: m.symbol,
    name: m.name,
    price: m.price,
    change: m.change,
    changePct: m.changePct,
  });
  return {
    gainers: [...items].sort((a, b) => b.changePct - a.changePct).slice(0, 10).map(strip),
    losers: [...items].sort((a, b) => a.changePct - b.changePct).slice(0, 10).map(strip),
    mostActive: [...items].sort((a, b) => b.volume - a.volume).slice(0, 10).map(strip),
    source: "watchlist",
  };
}

const emptyList = (): MoverList => ({ gainers: [], losers: [], mostActive: [], source: "screener" });

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const exchange = (searchParams.get("exchange") || "").trim().toUpperCase();
  const regions: Region[] = exchange === "US" ? ["US"] : exchange === "IN" ? ["IN"] : ["US", "IN"];

  const results = await Promise.all(
    regions.map(async (region) => ({
      region,
      list: (await fetchScreener(region)) ?? (await fetchWatchlist(region)),
    })),
  );

  if (results.every((r) => r.list === null)) {
    return NextResponse.json({ error: "Movers unavailable" }, { status: 502 });
  }

  const headers = { "Cache-Control": "public, max-age=60" };
  if (regions.length === 1) {
    const list = results[0].list ?? emptyList();
    return NextResponse.json({ exchange: regions[0], ...list }, { headers });
  }
  const us = results.find((r) => r.region === "US")?.list ?? emptyList();
  const inList = results.find((r) => r.region === "IN")?.list ?? emptyList();
  return NextResponse.json({ us, in: inList }, { headers });
}
