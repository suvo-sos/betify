import { NextResponse } from "next/server";
import { getChartSeries } from "@/lib/yahoo-server";

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const symbol = (searchParams.get("symbol") || "AAPL").toUpperCase();
  const range = searchParams.get("range") || "1y";
  const interval = searchParams.get("interval") || "1d";
  const series = await getChartSeries(symbol, range, interval);
  if (!series) {
    return NextResponse.json({ error: "Chart data unavailable" }, { status: 502 });
  }
  return NextResponse.json(series, {
    headers: { "Cache-Control": "public, max-age=30" },
  });
}
