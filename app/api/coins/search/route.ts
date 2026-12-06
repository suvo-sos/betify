import { NextResponse } from "next/server";
import { searchYahooCrypto } from "@/lib/yahoo-server";

/**
 * GET /api/coins/search?q=doge — live crypto search for the Home Page
 * search box. Yahoo Finance's index covers thousands of coins and returns
 * the USD pair (BTC-USD, DOGE-USD, …) plus the coin name. This is a
 * separate route from /api/search because that one intentionally filters
 * crypto out (it serves stock search).
 *
 * No API key required. 5-minute cache lives in the yahoo-server helper
 * (in-memory Map, plus KV when running on the Worker). On Yahoo failure
 * this returns 502 and the client falls back to the bundled COINS list.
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
  const limit = Math.min(Math.max(parseInt(searchParams.get("limit") || "25", 10) || 25, 5), 40);
  const results = await searchYahooCrypto(q, limit);
  if (results === null) {
    return NextResponse.json(
      { error: "Coin search unavailable", results: [] },
      { status: 502 },
    );
  }
  return NextResponse.json(
    { query: q, count: results.length, source: "yahoo", results },
    { headers: { "Cache-Control": "public, max-age=300" } },
  );
}
