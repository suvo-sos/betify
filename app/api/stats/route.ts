import { NextResponse } from "next/server";
import { getStats } from "@/lib/yahoo-server";

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const symbol = (searchParams.get("symbol") || "AAPL").toUpperCase();
  const stats = await getStats(symbol);
  if (!stats) {
    return NextResponse.json({ error: "Stats unavailable" }, { status: 502 });
  }
  return NextResponse.json(stats, {
    headers: { "Cache-Control": "public, max-age=30" },
  });
}
