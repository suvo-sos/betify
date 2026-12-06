import { NextResponse } from "next/server";
import { getSecFilings } from "@/lib/sec-filings";

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const rawSymbol = (searchParams.get("symbol") || "AAPL").trim().toUpperCase();

  const result = await getSecFilings(rawSymbol, 10);
  if (result.error) {
    return NextResponse.json({ error: result.error }, { status: 502 });
  }
  if (!result.filings.length && result.cik === null) {
    return NextResponse.json({
      symbol: rawSymbol,
      cik: null,
      filings: [],
      note: "No SEC filings found for this symbol",
    });
  }

  return NextResponse.json(
    { symbol: rawSymbol, cik: result.cik, filings: result.filings },
    { headers: { "Cache-Control": "public, max-age=300" } },
  );
}
