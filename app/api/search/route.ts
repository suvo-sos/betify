import { NextResponse } from "next/server";
import { searchYahoo } from "@/lib/yahoo-server";

/**
 * Live stock search, proxied server-side through Yahoo Finance search.
 * The browser cannot call Yahoo directly (no CORS header), but the server
 * route can. Yahoo's search index covers tens of thousands of tickers
 * worldwide — NYSE/NASDAQ, HKEX, SSE/SZSE, NSE/BSE, indices and more.
 * No API key required. On Yahoo failure this returns 502 and the client
 * falls back to the bundled 77-ticker local list.
 */
export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const q = (searchParams.get("q") || "").trim();
  if (!q) {
    return NextResponse.json({ error: "Missing query" }, { status: 400 });
  }
  if (q.length > 100) {
    return NextResponse.json({ error: "Query too long" }, { status: 400 });
  }
  const limit = Math.min(Math.max(parseInt(searchParams.get("limit") || "20", 10) || 20, 5), 30);
  const results = await searchYahoo(q, limit);
  if (results === null) {
    return NextResponse.json(
      { error: "Yahoo search unavailable", results: [] },
      { status: 502 },
    );
  }
  return NextResponse.json(
    { query: q, count: results.length, source: "yahoo", results },
    { headers: { "Cache-Control": "public, max-age=60" } },
  );
}
