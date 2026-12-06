export interface Candle {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export interface ChartSeries {
  candles: Candle[];
  prevClose: number | null;
  currency: string;
  source: "yahoo" | "stooq";
}

export interface StockStats {
  symbol: string;
  price: number | null;
  prevClose: number | null;
  open: number | null;
  dayLow: number | null;
  dayHigh: number | null;
  week52Low: number | null;
  week52High: number | null;
  volume: number | null;
  avgVolume: number | null;
  marketCap: number | null;
  pe: number | null;
  currency: string;
}

const TIMEOUT_MS = 7000;

type QuoteSummaryResult = {
  quoteSummary?: {
    result?: Array<{
      defaultKeyStatistics?: { enterpriseValue?: { raw?: number }; trailingPE?: { raw?: number } };
      summaryDetail?: { marketCap?: { raw?: number } };
    }>;
  };
};

function fetchWithTimeout(url: string, ms = TIMEOUT_MS): Promise<Response> {
  const ctrl = new AbortController();
  const id = setTimeout(() => ctrl.abort(), ms);
  return fetch(url, { signal: ctrl.signal }).finally(() => clearTimeout(id));
}

function proxiedUrls(target: string): string[] {
  const enc = encodeURIComponent(target);
  return [
    target,
    `https://query1.finance.yahoo.com${target.replace(/^https:\/\/query2\.finance\.yahoo\.com/, "")}`,
    `https://api.allorigins.win/raw?url=${enc}`,
    `https://api.codetabs.com/v1/proxy?quest=${enc}`,
  ];
}

/** Race several URLs; first successful (ok) response wins. */
async function raceFetch(urls: string[]): Promise<Response> {
  const attempts = urls.map(async (u) => {
    const r = await fetchWithTimeout(u);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r;
  });
  return Promise.any(attempts);
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

export function parseYahooChart(json: unknown): ChartSeries | null {
  const root = json as { chart?: { result?: Array<Record<string, unknown>> } };
  const result = root?.chart?.result?.[0];
  if (!result) return null;
  const meta = (result.meta ?? {}) as Record<string, unknown>;
  const timestamps = (result.timestamp ?? []) as number[];
  const indicators = result.indicators as { quote?: Array<Record<string, unknown[]>> } | undefined;
  const quote = indicators?.quote?.[0] ?? {};
  const opens = (quote.open ?? []) as Array<number | null>;
  const highs = (quote.high ?? []) as Array<number | null>;
  const lows = (quote.low ?? []) as Array<number | null>;
  const closes = (quote.close ?? []) as Array<number | null>;
  const volumes = (quote.volume ?? []) as Array<number | null>;
  const candles: Candle[] = [];
  timestamps.forEach((t, i) => {
    const c = closes[i];
    if (t == null || c == null) return;
    candles.push({
      t: t * 1000,
      o: opens[i] ?? c,
      h: highs[i] ?? c,
      l: lows[i] ?? c,
      c,
      v: volumes[i] ?? 0,
    });
  });
  if (candles.length === 0) return null;
  const closesOnly = candles.map((c) => c.c);
  const prevClose =
    closesOnly.length > 1 ? closesOnly[closesOnly.length - 2] : num(meta.chartPreviousClose);
  return {
    candles,
    prevClose,
    currency: (meta.currency as string) || "USD",
    source: "yahoo",
  };
}

export async function fetchYahooChart(
  symbol: string,
  range = "1y",
  interval = "1d",
): Promise<ChartSeries | null> {
  const target = `https://query2.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=${interval}&includePrePost=false`;
  try {
    const res = await raceFetch(proxiedUrls(target));
    const json = await res.json();
    return parseYahooChart(json);
  } catch {
    return null;
  }
}

function stooqSymbol(symbol: string): string {
  // Stooq uses lower-case suffixes: aapl.us, 0700.hk, 600519.ss, reliance.ns
  if (symbol.startsWith("^")) return "";
  return symbol.toLowerCase();
}

async function fetchStooqSeries(symbol: string): Promise<ChartSeries | null> {
  const s = stooqSymbol(symbol);
  if (!s) return null;
  const url = `https://stooq.com/q/d/l/?s=${encodeURIComponent(s)}&i=d`;
  try {
    const res = await fetchWithTimeout(url);
    if (!res.ok) return null;
    const text = await res.text();
    const lines = text.trim().split("\n").slice(1);
    const candles: Candle[] = [];
    for (const line of lines) {
      const [date, o, h, l, c, v] = line.split(",");
      const close = parseFloat(c);
      if (!date || !Number.isFinite(close)) continue;
      candles.push({
        t: new Date(`${date}T00:00:00Z`).getTime(),
        o: parseFloat(o) || close,
        h: parseFloat(h) || close,
        l: parseFloat(l) || close,
        c: close,
        v: parseFloat(v) || 0,
      });
    }
    if (candles.length === 0) return null;
    return {
      candles,
      prevClose: candles.length > 1 ? candles[candles.length - 2].c : null,
      currency: "USD",
      source: "stooq",
    };
  } catch {
    return null;
  }
}

export async function fetchChartSeries(
  symbol: string,
  range = "1y",
  interval = "1d",
): Promise<ChartSeries> {
  // Same-origin server route first: Yahoo sends no CORS header, so a
  // browser-direct fetch is blocked, but the server route works.
  try {
    const res = await fetchWithTimeout(
      `/api/chart?symbol=${encodeURIComponent(symbol)}&range=${range}&interval=${interval}`,
      10000,
    );
    if (res.ok) {
      const series = (await res.json()) as ChartSeries;
      if (series?.candles?.length) return series;
    }
  } catch {
    /* fall through to browser fallback */
  }
  const yahoo = await fetchYahooChart(symbol, range, interval);
  if (yahoo) return yahoo;
  const stooq = await fetchStooqSeries(symbol);
  if (stooq) return stooq;
  throw new Error("Chart data unavailable");
}

async function fetchValuation(symbol: string): Promise<{ marketCap: number | null; pe: number | null }> {
  const out = { marketCap: null as number | null, pe: null as number | null };
  const v7 = `https://query2.finance.yahoo.com/v7/finance/quote?symbols=${encodeURIComponent(symbol)}`;
  const v10 = `https://query2.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(symbol)}?modules=defaultKeyStatistics,summaryDetail`;
  const jobs: Promise<void>[] = [
    (async () => {
      try {
        const res = await raceFetch(proxiedUrls(v7));
        const json = (await res.json()) as { quoteResponse?: { result?: Array<Record<string, unknown>> } };
        const q = json?.quoteResponse?.result?.[0];
        if (q) {
          out.marketCap = num(q.marketCap) ?? out.marketCap;
          out.pe = num(q.trailingPE) ?? out.pe;
        }
      } catch {
        /* best effort */
      }
    })(),
    (async () => {
      try {
        const res = await raceFetch(proxiedUrls(v10));
        const json = (await res.json()) as unknown as QuoteSummaryResult;
        const r = json?.quoteSummary?.result?.[0];
        if (r) {
          out.marketCap = r.defaultKeyStatistics?.enterpriseValue?.raw ?? r.summaryDetail?.marketCap?.raw ?? out.marketCap;
          out.pe = r.defaultKeyStatistics?.trailingPE?.raw ?? out.pe;
        }
      } catch {
        /* best effort */
      }
    })(),
  ];
  await Promise.allSettled(jobs);
  return out;
}

/** Load full stats for a card. Retries the chart load up to 3 attempts. */
export async function fetchStats(symbol: string, currencyFallback = "USD"): Promise<StockStats> {
  // Same-origin server route first (see fetchChartSeries for why).
  try {
    const res = await fetchWithTimeout(`/api/stats?symbol=${encodeURIComponent(symbol)}`, 10000);
    if (res.ok) {
      const stats = (await res.json()) as StockStats;
      if (stats?.price != null) return stats;
    }
  } catch {
    /* fall through to browser fallback */
  }
  let series: ChartSeries | null = null;
  for (let attempt = 0; attempt < 3 && !series; attempt++) {
    series = await fetchYahooChart(symbol, "1mo", "1d");
    if (!series) series = await fetchStooqSeries(symbol);
  }
  if (!series || series.candles.length === 0) {
    throw new Error("Stats unavailable");
  }
  const last = series.candles[series.candles.length - 1];
  const prevClose = series.prevClose ?? last.c;
  // 52-week range from a 1y series when available, else the 1mo window.
  let week52Low = last.l;
  let week52High = last.h;
  const year = await fetchYahooChart(symbol, "1y", "1d").catch(() => null);
  if (year && year.candles.length > 0) {
    week52Low = Math.min(...year.candles.map((c) => c.l));
    week52High = Math.max(...year.candles.map((c) => c.h));
  }
  const valuation = await fetchValuation(symbol);
  const volumes = series.candles.map((c) => c.v).filter((v) => v > 0);
  return {
    symbol,
    price: last.c,
    prevClose,
    open: last.o,
    dayLow: last.l,
    dayHigh: last.h,
    week52Low,
    week52High,
    volume: last.v || null,
    avgVolume: volumes.length ? Math.round(volumes.reduce((a, b) => a + b, 0) / volumes.length) : null,
    marketCap: valuation.marketCap,
    pe: valuation.pe,
    currency: series.currency || currencyFallback,
  };
}

const CURRENCY_SYMBOLS: Record<string, string> = {
  USD: "$",
  INR: "₹",
  HKD: "HK$",
  CNY: "¥",
  GBP: "£",
  EUR: "€",
  JPY: "¥",
};

export function currencySymbol(currency = ""): string {
  return CURRENCY_SYMBOLS[currency] ?? (currency ? `${currency} ` : "");
}

export function formatPrice(v: number | null, currency = ""): string {
  if (v == null) return "—";
  const sym = currencySymbol(currency);
  const num = v.toLocaleString("en-US", { maximumFractionDigits: 2 });
  if (!sym) return num;
  return sym.endsWith(" ") ? `${sym}${num}` : `${sym}${num}`;
}

export function formatCompact(v: number | null): string {
  if (v == null) return "—";
  if (v >= 1e12) return `${(v / 1e12).toFixed(2)}T`;
  if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return v.toLocaleString("en-US");
}

export function formatStatsText(stockName: string, symbol: string, s: StockStats): string {
  const gain = s.price != null && s.prevClose != null ? s.price - s.prevClose : null;
  const gainPct = gain != null && s.prevClose ? (gain / s.prevClose) * 100 : null;
  return [
    `${stockName} (${symbol})`,
    `Price: ${formatPrice(s.price, s.currency)}`,
    `Gain: ${gain == null ? "—" : `${gain >= 0 ? "+" : ""}${gain.toFixed(2)} (${gainPct?.toFixed(2)}%)`}`,
    `Prev close: ${formatPrice(s.prevClose, s.currency)}`,
    `Open: ${formatPrice(s.open, s.currency)}`,
    `Day range: ${formatPrice(s.dayLow, s.currency)} – ${formatPrice(s.dayHigh, s.currency)}`,
    `52-week range: ${formatPrice(s.week52Low, s.currency)} – ${formatPrice(s.week52High, s.currency)}`,
    `Volume: ${formatCompact(s.volume)}`,
    `Avg volume: ${formatCompact(s.avgVolume)}`,
    `Market cap: ${formatCompact(s.marketCap)}`,
    `P/E: ${s.pe?.toFixed(2) ?? "—"}`,
    `Currency: ${s.currency}`,
  ].join("\n");
}
