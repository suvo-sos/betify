import { NextResponse } from "next/server";
import { getQuoteSummary } from "@/lib/yahoo-server";

type FinRow = {
  period: string;
  endDate: number | null;
  totalRevenue: number | null;
  grossProfit: number | null;
  netIncome: number | null;
  operatingIncome: number | null;
};

function rawNum(v: any): number | null {
  if (v && typeof v === "object" && typeof v.raw === "number") return v.raw;
  if (typeof v === "number" && Number.isFinite(v)) return v;
  return null;
}

async function fetchTimeseries(symbol: string): Promise<FinRow[] | null> {
  const period2 = Math.floor(Date.now() / 1000);
  const period1 = period2 - 5 * 365 * 24 * 60 * 60;
  const types = ["quarterlyTotalRevenue", "quarterlyGrossProfit", "quarterlyNetIncome", "quarterlyOperatingIncome"].join(",");
  const url = `https://query2.finance.yahoo.com/ws/fundamentals-timeseries/v1/finance/timeseries/${encodeURIComponent(symbol)}?type=${types}&period1=${period1}&period2=${period2}`;
  for (const host of ["query2.finance.yahoo.com", "query1.finance.yahoo.com"]) {
    const u = url.replace("query2.finance.yahoo.com", host);
    try {
      const res = await fetch(u, { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(8000) });
      if (!res.ok) continue;
      const json = await res.json() as any;
      const results = json?.timeseries?.result;
      if (!Array.isArray(results)) continue;
      const byTs = new Map<number, FinRow>();
      const getRow = (ts: number) => {
        if (!byTs.has(ts)) {
          const d = new Date(ts * 1000);
          const qNum = Math.floor(d.getUTCMonth() / 3) + 1;
          byTs.set(ts, { period: `Q${qNum} ${d.getUTCFullYear()}`, endDate: ts * 1000, totalRevenue: null, grossProfit: null, netIncome: null, operatingIncome: null });
        }
        return byTs.get(ts)!;
      };
      for (const r of results) {
        const map: Record<string, keyof FinRow> = {
          quarterlyTotalRevenue: "totalRevenue",
          quarterlyGrossProfit: "grossProfit",
          quarterlyNetIncome: "netIncome",
          quarterlyOperatingIncome: "operatingIncome",
        };
        for (const [k, field] of Object.entries(map)) {
          const arr = r?.[k];
          if (!Array.isArray(arr)) continue;
          for (const item of arr) {
            const ts = rawNum(item?.asOfDate) ? Math.floor(new Date(item.asOfDate).getTime() / 1000) : (typeof item?.timestamp === "number" ? item.timestamp : null);
            // timeseries items often have asOfDate string; also result has timestamp array alignment isn't direct. Better use asOfDate.
            const asOf = item?.asOfDate;
            const t = asOf ? Math.floor(new Date(asOf).getTime() / 1000) : (typeof r?.timestamp?.[arr.indexOf(item)] === "number" ? r.timestamp[arr.indexOf(item)] : null);
            if (!t) continue;
            const row = getRow(t);
            (row[field] as number | null) = rawNum(item?.reportedValue);
          }
        }
      }
      const rows = Array.from(byTs.values()).sort((a, b) => (a.endDate ?? 0) - (b.endDate ?? 0));
      if (rows.length > 0) return rows;
    } catch {
      // try next host
    }
  }
  return null;
}

async function fetchFromQuoteSummary(symbol: string): Promise<FinRow[] | null> {
  const summary = await getQuoteSummary(symbol);
  if (!summary) return null;
  const q = (summary as any).incomeStatementHistoryQuarterly?.incomeStatementHistory;
  const rows: FinRow[] = Array.isArray(q) ? q.map((r: any, i: number) => {
    const endRaw = rawNum(r?.endDate);
    const endDate = endRaw ? endRaw * 1000 : null;
    const d = endDate ? new Date(endDate) : null;
    const month = d ? d.getUTCMonth() : -1;
    const year = d ? d.getUTCFullYear() : null;
    const qNum = month >= 0 ? Math.floor(month / 3) + 1 : null;
    return {
      period: qNum && year ? `Q${qNum} ${year}` : `Q${i + 1}`,
      endDate,
      totalRevenue: rawNum(r?.totalRevenue),
      grossProfit: rawNum(r?.grossProfit),
      netIncome: rawNum(r?.netIncome),
      operatingIncome: rawNum(r?.operatingIncome),
    };
  }) : [];
  rows.sort((a, b) => (a.endDate ?? 0) - (b.endDate ?? 0));
  return rows.length > 0 ? rows : null;
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const symbol = (searchParams.get("symbol") || "").trim().toUpperCase();
  if (!symbol) return NextResponse.json({ error: "Missing symbol" }, { status: 400 });

  const rows = (await fetchTimeseries(symbol)) ?? (await fetchFromQuoteSummary(symbol));
  if (!rows) return NextResponse.json({ error: "Financials unavailable", items: [] }, { status: 502 });
  return NextResponse.json({ symbol, items: rows }, { headers: { "Cache-Control": "public, max-age=300" } });
}
