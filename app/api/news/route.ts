import { NextResponse } from "next/server";
import { getNews } from "@/lib/yahoo-server";

function rangeMs(range: string): number | null {
  const day = 24 * 60 * 60 * 1000;
  switch (range) {
    case "1D": return day;
    case "1W": return 7 * day;
    case "1M": return 30 * day;
    case "2M": return 60 * day;
    case "3M": return 90 * day;
    case "4M": return 120 * day;
    case "5M": return 150 * day;
    case "6M": return 180 * day;
    case "1Y": return 365 * day;
    case "5Y": return 5 * 365 * day;
    case "MAX": return null;
    default: return null;
  }
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const symbol = (searchParams.get("symbol") || "").trim().toUpperCase();
  const range = (searchParams.get("range") || "").trim().toUpperCase();
  const name = (searchParams.get("name") || "").trim();
  if (!symbol) return NextResponse.json({ error: "Missing symbol" }, { status: 400 });
  // Single-stock news: strict — only items actually about this company.
  let news = await getNews(symbol, 50, name || undefined, true);
  if (!news || news.length === 0) {
    const base = symbol.replace(/\.[A-Z]+$/, "");
    if (base && base !== symbol) news = await getNews(base, 50, name || undefined, true);
  }
  if ((!news || news.length === 0) && name) {
    news = await getNews(name, 50, name, true);
  }
  if (news === null) return NextResponse.json({ error: "News unavailable", items: [] }, { status: 502 });
  const ms = rangeMs(range);
  const cutoff = ms ? Date.now() - ms : null;
  const items = cutoff ? news.filter((n) => !n.publishedAt || n.publishedAt >= cutoff) : news;
  return NextResponse.json({ symbol, items }, { headers: { "Cache-Control": "public, max-age=300" } });
}
