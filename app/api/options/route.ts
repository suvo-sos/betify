import { NextResponse } from "next/server";

/**
 * Options chain, proxied server-side through Yahoo Finance's options
 * endpoint (query2/query1.finance.yahoo.com/v7/finance/options/{symbol}).
 * No API key required, but Yahoo requires a cookie + crumb session for
 * this endpoint (plain requests return "Invalid Crumb"), so a session is
 * fetched from fc.yahoo.com and refreshed when Yahoo rejects it.
 * On Yahoo failure, or when the symbol has no options, this returns 502
 * and the client says so honestly instead of inventing a chain.
 *
 * GET /api/options?symbol=AAPL&date=1796169600
 *   symbol: ticker (required)
 *   date: unix expiry timestamp (optional — defaults to the nearest expiry)
 *
 * Response: {
 *   symbol, currentPrice, expirationDates: number[],
 *   expirationDate: number,
 *   calls: [{ strike, lastPrice, bid, ask, volume, openInterest, impliedVolatility }],
 *   puts: [same]
 * }
 * currentPrice comes from optionChain.result[0].quote.regularMarketPrice.
 * impliedVolatility is a fraction (0.25 = 25%). Nulls where Yahoo has
 * no value for a contract.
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

type YahooOption = {
  strike?: number;
  lastPrice?: number;
  bid?: number;
  ask?: number;
  volume?: number;
  openInterest?: number;
  impliedVolatility?: number;
};

type OptionRow = {
  strike: number | null;
  lastPrice: number | null;
  bid: number | null;
  ask: number | null;
  volume: number | null;
  openInterest: number | null;
  impliedVolatility: number | null;
};

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function mapOption(o: YahooOption): OptionRow {
  return {
    strike: num(o.strike),
    lastPrice: num(o.lastPrice),
    bid: num(o.bid),
    ask: num(o.ask),
    volume: num(o.volume),
    openInterest: num(o.openInterest),
    impliedVolatility: num(o.impliedVolatility),
  };
}

type OptionsPayload = {
  symbol: string;
  currentPrice: number | null;
  expirationDates: number[];
  expirationDate: number;
  calls: OptionRow[];
  puts: OptionRow[];
};

async function fetchOptions(
  symbol: string,
  date: string | null,
  sess: YahooSession,
): Promise<{ payload: OptionsPayload | null; unauthorized: boolean }> {
  for (const host of ["query2", "query1"]) {
    try {
      const qs = new URLSearchParams({ crumb: sess.crumb });
      if (date) qs.set("date", date);
      const res = await fetch(
        `https://${host}.finance.yahoo.com/v7/finance/options/${encodeURIComponent(symbol)}?${qs.toString()}`,
        {
          headers: { "User-Agent": UA, Cookie: sess.cookie },
          signal: AbortSignal.timeout(10000),
        },
      );
      if (!res.ok) continue;
      const json = (await res.json()) as {
        optionChain?: {
          result?: Array<{
            quote?: { regularMarketPrice?: number };
            expirationDates?: number[];
            options?: Array<{
              expirationDate?: number;
              calls?: YahooOption[];
              puts?: YahooOption[];
            }>;
          }>;
          error?: { code?: string };
        };
      };
      if (json?.optionChain?.error) {
        return {
          payload: null,
          unauthorized: json.optionChain.error.code === "Unauthorized",
        };
      }
      const result = json?.optionChain?.result?.[0];
      const chain = result?.options?.[0];
      if (!result || !chain || !Array.isArray(chain.calls) || !Array.isArray(chain.puts)) {
        return { payload: null, unauthorized: false };
      }
      return {
        payload: {
          symbol,
          currentPrice: num(result.quote?.regularMarketPrice),
          expirationDates: (result.expirationDates ?? []).filter(
            (d): d is number => typeof d === "number",
          ),
          expirationDate: typeof chain.expirationDate === "number" ? chain.expirationDate : 0,
          calls: chain.calls.map(mapOption),
          puts: chain.puts.map(mapOption),
        },
        unauthorized: false,
      };
    } catch {
      // Try the other host.
    }
  }
  return { payload: null, unauthorized: false };
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const symbol = (searchParams.get("symbol") || "").trim().toUpperCase();
  if (!symbol) {
    return NextResponse.json({ error: "Missing symbol" }, { status: 400 });
  }
  if (symbol.length > 20) {
    return NextResponse.json({ error: "Symbol too long" }, { status: 400 });
  }
  const date = searchParams.get("date");

  const sess = await getSession();
  if (!sess) {
    return NextResponse.json({ error: "Yahoo options unavailable" }, { status: 502 });
  }
  let { payload, unauthorized } = await fetchOptions(symbol, date, sess);
  if (payload === null && unauthorized) {
    // Stale crumb — one retry with a fresh session.
    session = null;
    const fresh = await getSession();
    if (fresh) ({ payload } = await fetchOptions(symbol, date, fresh));
  }
  if (payload === null) {
    return NextResponse.json(
      { error: "Options unavailable for this symbol" },
      { status: 502 },
    );
  }
  return NextResponse.json(payload, {
    headers: { "Cache-Control": "public, max-age=60" },
  });
}
