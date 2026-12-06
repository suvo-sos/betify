import { NextResponse } from "next/server";
import { getQuoteSummary } from "@/lib/yahoo-server";

/**
 * Terminal data: Yahoo quoteSummary (profile, valuation, dividends,
 * earnings, analyst ratings, holders, financial statements), fetched
 * server-side — the browser cannot call Yahoo directly (no CORS header)
 * and the v10 endpoint is flaky, so lib/yahoo-server merges module
 * groups and tolerates partial failures. No API key needed.
 * News/AI are served by their own routes (/api/news, /api/ai via OpenRouter).
 */
export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const symbol = (searchParams.get("symbol") || "AAPL").toUpperCase();
  const summary = await getQuoteSummary(symbol);
  if (!summary) {
    return NextResponse.json({ error: "Terminal data unavailable" }, { status: 502 });
  }
  return NextResponse.json(
    { symbol, summary },
    { headers: { "Cache-Control": "public, max-age=30" } },
  );
}
