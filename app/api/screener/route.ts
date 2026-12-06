import { NextResponse } from "next/server";

/**
 * Stock screener, proxied server-side through Yahoo Finance's screener
 * POST endpoint (query1/query2.finance.yahoo.com/v1/finance/screener).
 * No API key required, but Yahoo requires a cookie + crumb session for
 * this endpoint (plain requests return "Invalid Crumb"), so a session is
 * fetched from fc.yahoo.com and refreshed when Yahoo rejects it.
 * On Yahoo failure this returns 502 and the client shows an honest
 * "unavailable" state instead of inventing results.
 *
 * GET /api/screener?sector=Technology&minMarketCap=1000000000&maxPe=30
 *   &minDividendYield=2&sort=gainers
 *   sector: Yahoo sector name, e.g. Technology, Healthcare, Energy
 *   minMarketCap: minimum market cap in the quote currency (number).
 *     Defaults to $1,000,000,000 when not given, so the unfiltered
 *     gainers/losers lists are large-cap names rather than penny
 *     stocks; pass minMarketCap=0 to include everything.
 *   maxPe: maximum trailing P/E (number)
 *   minDividendYield: minimum dividend yield in PERCENT (2 = 2%).
 *     Yahoo's screener stores dividendYield in percent units.
 *   sort: gainers | losers | mcap (default gainers)
 *
 * Response: [{ symbol, name, price, changePct, marketCap, pe,
 *   dividendYield, sector }] — dividendYield is in percent (2.4 = 2.4%),
 *   changePct is in percent too. Nulls where Yahoo has no value.
 */

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

type YahooSession = { cookie: string; crumb: string; at: number };
let session: YahooSession | null = null;

function parseCookies(res: Response): string {
  const getter = (
    res.headers as unknown as { getSetCookie?: () => string[] }
  ).getSetCookie;
  let parts: string[] = [];
  if (typeof getter === "function") {
    parts = getter.call(res.headers);
  } else {
    const raw = res.headers.get("set-cookie") ?? "";
    // Fallback when headers are combined: split on a comma that starts a
    // new "name=value" pair (Expires dates contain commas, so a plain
    // split on ", " would break them).
    parts = raw ? raw.split(/,(?=\s*[^;,=\s]+\s*=)/) : [];
  }
  return parts
    .map((c) => c.split(";")[0].trim())
    .filter(Boolean)
    .join("; ");
}

async function getSession(): Promise<YahooSession | null> {
  if (session && Date.now() - session.at < 30 * 60 * 1000) return session;
  try {
    const cookieRes = await fetch("https://fc.yahoo.com", {
      headers: { "User-Agent": UA },
      signal: AbortSignal.timeout(8000),
    });
    const cookie = parseCookies(cookieRes);
    if (!cookie) return null;
    for (const host of ["query2", "query1"]) {
      try {
        const crumbRes = await fetch(`https://${host}.finance.yahoo.com/v1/test/getcrumb`, {
          headers: { "User-Agent": UA, Cookie: cookie },
          signal: AbortSignal.timeout(8000),
        });
        if (!crumbRes.ok) continue;
        const crumb = (await crumbRes.text()).trim();
        if (!crumb || crumb.includes("Unauthorized")) continue;
        session = { cookie, crumb, at: Date.now() };
        return session;
      } catch {
        // Try the other host.
      }
    }
    return null;
  } catch {
    return null;
  }
}

type ScreenerQuote = {
  symbol?: string;
  shortName?: string;
  longName?: string;
  regularMarketPrice?: number;
  regularMarketChangePercent?: number;
  marketCap?: number;
  trailingPE?: number;
  dividendYield?: number;
  sector?: string;
};

type ScreenerResult = {
  symbol: string;
  name: string | null;
  price: number | null;
  changePct: number | null;
  marketCap: number | null;
  pe: number | null;
  dividendYield: number | null;
  sector: string | null;
};

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

async function postScreener(
  body: Record<string, unknown>,
  sess: YahooSession,
): Promise<ScreenerQuote[] | null> {
  for (const host of ["query1", "query2"]) {
    try {
      const res = await fetch(
        `https://${host}.finance.yahoo.com/v1/finance/screener?crumb=${encodeURIComponent(sess.crumb)}`,
        {
          method: "POST",
          headers: {
            "User-Agent": UA,
            "Content-Type": "application/json",
            Cookie: sess.cookie,
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(10000),
        },
      );
      if (!res.ok) continue;
      const json = (await res.json()) as {
        finance?: { result?: Array<{ quotes?: ScreenerQuote[] }>; error?: { code?: string } };
      };
      if (json?.finance?.error) {
        // Stale crumb — clear the session so the caller retries fresh.
        if (json.finance.error.code === "Unauthorized") session = null;
        return null;
      }
      const quotes = json?.finance?.result?.[0]?.quotes;
      if (Array.isArray(quotes)) return quotes;
    } catch {
      // Try the other host.
    }
  }
  return null;
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const sector = (searchParams.get("sector") || "").trim().slice(0, 60);
  const minMarketCap = parseFloat(searchParams.get("minMarketCap") || "");
  const maxPe = parseFloat(searchParams.get("maxPe") || "");
  const minDividendYield = parseFloat(searchParams.get("minDividendYield") || "");
  const sort = searchParams.get("sort") || "gainers";

  const sortField =
    sort === "mcap" ? "intradaymarketcap" : "percentchange";
  const sortType =
    sort === "losers" ? "ASC" : "DESC";

  const operands: Record<string, unknown>[] = [];
  if (sector) operands.push({ operator: "eq", operands: ["sector", sector] });
  if (Number.isFinite(minMarketCap))
    operands.push({ operator: "gt", operands: ["intradaymarketcap", minMarketCap] });
  if (Number.isFinite(maxPe))
    operands.push({ operator: "lt", operands: ["trailingPE", maxPe] });
  if (Number.isFinite(minDividendYield))
    operands.push({ operator: "gt", operands: ["dividendYield", minDividendYield] });

  // Yahoo rejects an empty "and" query, so with no filters at all fall
  // back to a $1B+ market-cap floor: it also keeps the default
  // gainers/losers lists free of penny-stock noise (Yahoo's screener
  // ranks by percent change, so sub-$1 stocks with 1000%+ moves would
  // otherwise top every unfiltered list).
  const floor = Number.isFinite(minMarketCap) ? minMarketCap : 1000000000;
  const query =
    operands.length > 0
      ? { operator: "and", operands }
      : { operator: "gt", operands: ["intradaymarketcap", floor] };

  const body = {
    size: 25,
    offset: 0,
    sortField,
    sortType,
    quoteType: "EQUITY",
    query,
  };

  const sess = await getSession();
  if (!sess) {
    return NextResponse.json({ error: "Yahoo screener unavailable" }, { status: 502 });
  }
  let quotes = await postScreener(body, sess);
  if (quotes === null && session === null) {
    // Crumb was rejected — one retry with a fresh session.
    const fresh = await getSession();
    if (fresh) quotes = await postScreener(body, fresh);
  }
  if (quotes === null) {
    return NextResponse.json({ error: "Yahoo screener unavailable" }, { status: 502 });
  }

  // Yahoo's server-side market-cap filter is unreliable for some
  // exchanges (a listing with no intraday market cap slips through),
  // so enforce the floor on the returned marketCap too.
  const results: ScreenerResult[] = quotes
    .map((q) => ({
      symbol: typeof q.symbol === "string" ? q.symbol : "",
      name:
        (typeof q.longName === "string" && q.longName) ||
        (typeof q.shortName === "string" && q.shortName) ||
        null,
      price: num(q.regularMarketPrice),
      changePct: num(q.regularMarketChangePercent),
      marketCap: num(q.marketCap),
      pe: num(q.trailingPE),
      dividendYield: num(q.dividendYield),
      sector: typeof q.sector === "string" ? q.sector : null,
    }))
    .filter((r) => r.marketCap != null && r.marketCap >= floor);

  return NextResponse.json(results, {
    headers: { "Cache-Control": "public, max-age=60" },
  });
}
