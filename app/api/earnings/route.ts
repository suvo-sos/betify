import { NextResponse } from "next/server";
import { getQuoteSummary } from "@/lib/yahoo-server";

type EarningsItem = {
  symbol: string;
  earningsDate: number | null;
  earningsHigh: number | null;
  earningsLow: number | null;
};

/** Yahoo may return a timestamp as a plain number or as { raw: number }. */
function ts(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (v && typeof v === "object") {
    const raw = (v as { raw?: unknown }).raw;
    if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  }
  return null;
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const symbols = (searchParams.get("symbols") || "AAPL")
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean)
    .slice(0, 20);
  if (symbols.length === 0) {
    return NextResponse.json({ error: "No symbols provided" }, { status: 400 });
  }

  const results = await Promise.all(
    symbols.map(async (symbol): Promise<EarningsItem | null> => {
      const summary = await getQuoteSummary(symbol);
      if (!summary) return null;
      const ce = (summary.calendarEvents ?? {}) as Record<string, unknown>;
      // earningsDate may be a single value or an array of values.
      const rawDates = Array.isArray(ce.earningsDate) ? ce.earningsDate : [ce.earningsDate];
      // Use the earliest upcoming date; fall back to the earliest date present.
      const dates = rawDates.map(ts).filter((d): d is number => d !== null);
      const nowSec = Math.floor(Date.now() / 1000);
      const upcoming = dates.filter((d) => d >= nowSec - 86400);
      const earningsDate = (upcoming.length > 0 ? upcoming : dates).sort((a, b) => a - b)[0] ?? null;
      return {
        symbol,
        earningsDate,
        earningsHigh: ts(ce.earningsHigh),
        earningsLow: ts(ce.earningsLow),
      };
    }),
  );

  const items = results.filter((r): r is EarningsItem => r !== null);
  if (items.length === 0) {
    return NextResponse.json({ error: "Earnings data unavailable" }, { status: 502 });
  }
  return NextResponse.json(
    { items },
    { headers: { "Cache-Control": "public, max-age=300" } },
  );
}
