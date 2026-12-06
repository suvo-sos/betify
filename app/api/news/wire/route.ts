import { NextResponse } from "next/server";
import { getNews } from "@/lib/yahoo-server";
import { stockBySymbol } from "@/lib/stocks";

// News comes from Yahoo Finance + Google News RSS only — the same
// legitimate providers the rest of the app uses (they aggregate Reuters,
// Bloomberg, AP and other established outlets). No other news provider
// is used, so nothing here comes from a random or unverified source.
const REGION_SYMBOLS: Record<string, string[]> = {
  india: ["^NSEI", "^BSESN", "RELIANCE.NS", "TCS.NS", "INFY.NS", "HDFCBANK.NS"],
  usa: ["^GSPC", "AAPL", "MSFT", "NVDA", "TSLA", "AMZN"],
  hongkong: ["^HSI", "0700.HK", "9988.HK", "1299.HK", "0939.HK"],
  china: ["000001.SS", "399001.SZ", "BABA", "0700.HK", "^HSCE"],
};

// Industry → representative symbols. Same Yahoo Finance news, just
// scoped to that industry's big names.
export const INDUSTRY_SYMBOLS: Record<string, string[]> = {
  technology: ["AAPL", "MSFT", "NVDA", "GOOGL", "TCS.NS", "INFY.NS"],
  banking: ["HDFCBANK.NS", "ICICIBANK.NS", "SBIN.NS", "JPM", "BAC"],
  energy: ["RELIANCE.NS", "XOM", "CVX", "ONGC.NS"],
  healthcare: ["UNH", "JNJ", "SUNPHARMA.NS", "DRREDDY.NS"],
  auto: ["TATAMOTORS.NS", "MARUTI.NS", "TSLA", "F"],
  fmcg: ["HINDUNILVR.NS", "ITC.NS", "PG", "KO"],
  telecom: ["BHARTIARTL.NS", "T", "VZ"],
  metals: ["TATASTEEL.NS", "HINDALCO.NS", "RIO", "BHP"],
  ai: ["NVDA", "MSFT", "GOOGL", "META", "PLTR", "AI", "ANET"],
  aihardware: ["NVDA", "AMD", "AVGO", "TSM", "ASML", "SMCI", "MU"],
  semiconductors: ["NVDA", "AMD", "TSM", "ASML", "AVGO", "INTC", "QCOM"],
  cloud: ["MSFT", "AMZN", "CRM", "NOW", "SNOW", "GOOGL"],
  ev: ["TSLA", "RIVN", "LI", "NIO", "TATAMOTORS.NS"],
  crypto: ["BTC-USD", "COIN", "MSTR"],
};

export const INDUSTRIES = [
  ["technology", "Technology"],
  ["banking", "Banking"],
  ["energy", "Energy"],
  ["healthcare", "Healthcare"],
  ["auto", "Auto"],
  ["fmcg", "FMCG"],
  ["telecom", "Telecom"],
  ["metals", "Metals"],
  ["ai", "Artificial Intelligence"],
  ["aihardware", "AI Hardware & Compute"],
  ["semiconductors", "Semiconductors"],
  ["cloud", "Cloud & SaaS"],
  ["ev", "Electric Vehicles"],
  ["crypto", "Crypto"],
] as const;

const ALL_SYMBOLS = [
  "^GSPC",
  "AAPL",
  "MSFT",
  "NVDA",
  "TSLA",
  "AMZN",
  "RELIANCE.NS",
  "^NSEI",
  "BTC-USD",
];

export type WireItem = {
  title: string;
  link: string;
  publisher: string;
  publishedAt: number | null;
  symbol?: string;
};

/**
 * Market news wire: merges getNews() across the region's (or industry's)
 * major symbols, dedupes by link, newest first, top 30. Individual
 * symbol failures are tolerated; 502 only when every symbol's fetch fails.
 * ?region=india | usa | hongkong | china (default: all).
 * ?industry=technology | banking | energy | healthcare | auto | fmcg |
 * telecom | metals — wins over ?region=.
 */
export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const region = (searchParams.get("region") || "all").toLowerCase();
  const industry = (searchParams.get("industry") || "").toLowerCase();
  const symbols = (industry && INDUSTRY_SYMBOLS[industry]) || REGION_SYMBOLS[region] || ALL_SYMBOLS;
  // Pass each symbol's company name so Google News is searched by name
  // (real articles) instead of by ticker (stock-price/listing pages), and
  // pass the region so Google News uses that country's edition — otherwise
  // every region got US-edition stories.
  const settled = await Promise.allSettled(
    symbols.map((s) => getNews(s, 8, stockBySymbol(s)?.name, false, region)),
  );
  const seen = new Set<string>();
  const items: WireItem[] = [];
  let anyOk = false;
  settled.forEach((r, i) => {
    if (r.status !== "fulfilled" || r.value === null) return;
    anyOk = true;
    for (const n of r.value) {
      if (!n.title || !n.link) continue;
      const key = n.link || n.title.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({
        title: n.title,
        link: n.link,
        publisher: n.publisher,
        publishedAt: n.publishedAt,
        symbol: symbols[i],
      });
    }
  });
  if (!anyOk) {
    return NextResponse.json({ error: "News wire unavailable", items: [] }, { status: 502 });
  }
  items.sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0));
  return NextResponse.json(
    { items: items.slice(0, 30) },
    { headers: { "Cache-Control": "public, max-age=120" } },
  );
}
