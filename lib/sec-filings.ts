// SEC EDGAR filings, shared by the /api/filings route and the AI agent's
// get_sec_filings tool. US tickers only — SEC has no data for .NS stocks.

const SEC_UA = "StockTerminal/1.0 (stock terminal app)";

export type SecFiling = {
  form: string;
  filingDate: string;
  accessionNumber: string;
  primaryDocument: string;
  url: string;
};

const WANTED_FORMS = new Set(["10-K", "10-Q", "8-K"]);

type TickerRow = { cik_str: number; ticker: string; title: string };

// The SEC tickers file (~100KB+) changes rarely — cache it in memory
// for a day instead of re-fetching it on every filings request (SEC
// rate-limits aggressively).
let tickersCache: { at: number; data: Record<string, TickerRow> } | null = null;
const TICKERS_TTL_MS = 24 * 60 * 60 * 1000;

async function getTickers(headers: Record<string, string>): Promise<Record<string, TickerRow> | null> {
  if (tickersCache && Date.now() - tickersCache.at < TICKERS_TTL_MS) {
    return tickersCache.data;
  }
  try {
    const res = await fetch("https://www.sec.gov/files/company_tickers.json", {
      headers,
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as Record<string, TickerRow>;
    tickersCache = { at: Date.now(), data };
    return data;
  } catch {
    return null;
  }
}

export async function getSecFilings(
  symbol: string,
  limit = 10,
): Promise<{ symbol: string; cik: number | null; filings: SecFiling[]; error?: string }> {
  const rawSymbol = symbol.trim().toUpperCase();
  // SEC only covers US tickers — strip any exchange suffix (e.g. .NS).
  const ticker = rawSymbol.split(".")[0];
  const headers = { "User-Agent": SEC_UA, Accept: "application/json" };

  const tickers = await getTickers(headers);
  if (!tickers) return { symbol: rawSymbol, cik: null, filings: [], error: "SEC data unavailable" };

  const row = Object.values(tickers).find((t) => t.ticker.toUpperCase() === ticker);
  if (!row) return { symbol: rawSymbol, cik: null, filings: [] };

  const cik = String(row.cik_str).padStart(10, "0");
  let submissions: {
    filings?: {
      recent?: {
        form?: string[];
        filingDate?: string[];
        accessionNumber?: string[];
        primaryDocument?: string[];
      };
    };
  };
  try {
    const res = await fetch(`https://data.sec.gov/submissions/CIK${cik}.json`, {
      headers,
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return { symbol: rawSymbol, cik: row.cik_str, filings: [], error: "SEC data unavailable" };
    submissions = (await res.json()) as typeof submissions;
  } catch {
    return { symbol: rawSymbol, cik: row.cik_str, filings: [], error: "SEC data unavailable" };
  }

  const recent = submissions.filings?.recent;
  const filings: SecFiling[] = [];
  if (recent?.form) {
    const n = recent.form.length;
    for (let i = 0; i < n && filings.length < limit; i++) {
      const form = recent.form[i] ?? "";
      if (!WANTED_FORMS.has(form)) continue;
      const accessionNumber = recent.accessionNumber?.[i] ?? "";
      const primaryDocument = recent.primaryDocument?.[i] ?? "";
      const filingDate = recent.filingDate?.[i] ?? "";
      if (!accessionNumber || !primaryDocument || !filingDate) continue;
      const cikNoPad = String(row.cik_str);
      filings.push({
        form,
        filingDate,
        accessionNumber,
        primaryDocument,
        url: `https://www.sec.gov/Archives/edgar/data/${cikNoPad}/${accessionNumber.replace(/-/g, "")}/${primaryDocument}`,
      });
    }
  }

  return { symbol: rawSymbol, cik: row.cik_str, filings };
}
