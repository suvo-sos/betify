import { getChartSeries, getCompetitors, getNews, getQuoteSummary, getStats, type NewsItem } from "@/lib/yahoo-server";
import { stockBySymbol } from "@/lib/stocks";
import { getSecFilings } from "@/lib/sec-filings";
import {
  computeBollinger,
  computeMACD,
  computeRSI,
  computeSMA,
} from "@/lib/indicators";

// Full-power analysis tools for the AI agent: live price, news and
// chart indicators, all from the same Yahoo data the app itself uses.
// Never invent numbers — every figure comes from Yahoo/Stooq, and a
// missing feed is reported as unavailable.

function fmt(n: number | null | undefined, digits = 2): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return n.toLocaleString("en-IN", {
    minimumFractionDigits: 0,
    maximumFractionDigits: digits,
  });
}

function pct(n: number | null | undefined, digits = 2): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return `${n >= 0 ? "+" : ""}${n.toFixed(digits)}%`;
}

/** Compact big money: 1.24T, 450.5B, 12.3M. */
function big(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const abs = Math.abs(n);
  if (abs >= 1e12) return `${(n / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return fmt(n);
}

function cleanSymbol(symbol: string): string {
  return symbol.trim().toUpperCase();
}

// Yahoo quoteSummary values are { raw, fmt } objects.
type RawVal = { raw?: number; fmt?: string };
function num(v: unknown): number | undefined {
  if (typeof v === "object" && v !== null && "raw" in v) {
    const r = (v as RawVal).raw;
    return typeof r === "number" ? r : undefined;
  }
  return typeof v === "number" ? v : undefined;
}
function str(v: unknown): string | undefined {
  if (typeof v === "object" && v !== null && "fmt" in v) return (v as RawVal).fmt;
  return typeof v === "string" ? v : undefined;
}
function section(obj: Record<string, unknown> | null | undefined, key: string): Record<string, unknown> | null {
  if (!obj) return null;
  const v = obj[key];
  return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : null;
}
function list(obj: Record<string, unknown> | null | undefined, key: string): Record<string, unknown>[] {
  const s = section(obj, key);
  if (!s) return [];
  const arr = s[key] ?? s;
  return Array.isArray(arr) ? arr : [];
}
function nestedList(
  obj: Record<string, unknown> | null | undefined,
  outer: string,
  inner: string,
): Record<string, unknown>[] {
  const o = section(obj, outer);
  if (!o) return [];
  const a = o[inner];
  return Array.isArray(a) ? (a as Record<string, unknown>[]) : [];
}

/** Live price + key stats for one symbol. */
export async function getStockQuote(symbol: string): Promise<string> {
  const sym = cleanSymbol(symbol);
  if (!sym) return "No symbol provided.";
  const stats = await getStats(sym);
  if (!stats || stats.price == null) return `${sym}: live price unavailable right now.`;
  const change =
    stats.price != null && stats.prevClose != null
      ? ((stats.price - stats.prevClose) / stats.prevClose) * 100
      : null;
  const lines = [
    `${sym}: ${fmt(stats.price)} ${stats.currency}${change != null ? ` (${pct(change)} today)` : ""}.`,
    `Day range ${fmt(stats.dayLow)} – ${fmt(stats.dayHigh)}, open ${fmt(stats.open)}, prev close ${fmt(stats.prevClose)}.`,
    `52-week range ${fmt(stats.week52Low)} – ${fmt(stats.week52High)}.`,
    `Volume ${fmt(stats.volume, 0)} (avg ${fmt(stats.avgVolume, 0)}), market cap ${fmt(stats.marketCap, 0)}, P/E ${fmt(stats.pe)}.`,
  ];
  return lines.join("\n");
}

/** Recent news headlines for one symbol (strict: only about this company). */
export async function getStockNews(symbol: string, limit = 8): Promise<string> {
  const sym = cleanSymbol(symbol);
  if (!sym) return "No symbol provided.";
  const name = stockBySymbol(sym)?.name;
  let news: NewsItem[] | null = await getNews(sym, limit, name, true);
  if (!news || news.length === 0) {
    const base = sym.replace(/\.[A-Z]+$/, "");
    if (base && base !== sym) news = await getNews(base, limit, name, true);
  }
  if ((!news || news.length === 0) && name) {
    news = await getNews(name, limit, name, true);
  }
  if (!news || news.length === 0) return `${sym}: no recent news found.`;
  const lines = news.slice(0, limit).map((n) => {
    const when = n.publishedAt
      ? new Date(n.publishedAt).toLocaleDateString("en-IN", { day: "numeric", month: "short" })
      : "";
    return `• ${n.title} — ${n.publisher}${when ? `, ${when}` : ""}`;
  });
  return [`Recent news for ${sym}${name ? ` (${name})` : ""}:`, ...lines].join("\n");
}

/**
 * Chart + indicators for one symbol (1y daily candles): SMA 20/50, RSI 14,
 * MACD (12/26/9), Bollinger Bands (20, 2σ) — the same math the chart draws —
 * plus a plain-language read of trend, momentum and band position.
 */
export async function getChartAnalysis(symbol: string, range = "1y"): Promise<string> {
  const sym = cleanSymbol(symbol);
  if (!sym) return "No symbol provided.";
  const series = await getChartSeries(sym, range, "1d");
  if (!series || series.candles.length < 30) {
    return `${sym}: chart data unavailable right now (need at least 30 daily candles).`;
  }
  const candles = series.candles;
  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2];
  const monthAgo = candles[Math.max(0, candles.length - 22)];
  const close = last.c;
  const dayChg = prev ? ((close - prev.c) / prev.c) * 100 : null;
  const monthChg = ((close - monthAgo.c) / monthAgo.c) * 100;

  const sma20 = computeSMA(candles, 20);
  const sma50 = computeSMA(candles, 50);
  const rsi = computeRSI(candles, 14);
  const macd = computeMACD(candles);
  const bb = computeBollinger(candles, 20, 2);
  const i = candles.length - 1;
  const s20 = sma20[i];
  const s50 = sma50[i];
  const r = rsi[i];
  const m = macd.macd[i];
  const sig = macd.signal[i];
  const hist = macd.histogram[i];
  const up = bb.upper[i];
  const mid = bb.middle[i];
  const low = bb.lower[i];

  const lines: string[] = [
    `${sym} chart (${range}, daily, ${candles.length} candles, source: ${series.source}): last close ${fmt(close)} ${series.currency} (${pct(dayChg)} today, ${pct(monthChg)} over ~1 month).`,
  ];

  // Trend: price vs the two moving averages.
  if (s20 != null && s50 != null) {
    const trend =
      close > s20 && s20 > s50
        ? "uptrend — price above SMA 20 and SMA 20 above SMA 50"
        : close < s20 && s20 < s50
          ? "downtrend — price below SMA 20 and SMA 20 below SMA 50"
          : "mixed — price and the moving averages disagree";
    lines.push(`Trend: ${trend} (SMA 20 ${fmt(s20)}, SMA 50 ${fmt(s50)}).`);
  }

  // Momentum: RSI.
  if (r != null) {
    const state = r >= 70 ? "overbought" : r <= 30 ? "oversold" : "neutral";
    lines.push(`RSI 14: ${r.toFixed(1)} (${state}).`);
  }

  // MACD.
  if (m != null && sig != null) {
    const state = m > sig ? "bullish — MACD above its signal line" : "bearish — MACD below its signal line";
    lines.push(`MACD: ${fmt(m)} vs signal ${fmt(sig)} (histogram ${fmt(hist)}) — ${state}.`);
  }

  // Bollinger position (%B).
  if (up != null && low != null && mid != null) {
    const pctB = ((close - low) / (up - low)) * 100;
    const state =
      pctB >= 95 ? "touching the upper band (stretched)"
      : pctB <= 5 ? "touching the lower band (stretched)"
      : pctB > 50 ? "in the upper half of the bands"
      : "in the lower half of the bands";
    lines.push(
      `Bollinger Bands (20, 2σ): upper ${fmt(up)}, middle ${fmt(mid)}, lower ${fmt(low)} — price is ${pctB.toFixed(0)}% up the bands (${state}).`,
    );
  }

  return lines.join("\n");
}

/**
 * Fundamentals for one symbol: revenue, profit and margins (last 2 annual
 * statements), cash and debt, free cash flow, growth and returns.
 */
export async function getStockFinancials(symbol: string): Promise<string> {
  const sym = cleanSymbol(symbol);
  if (!sym) return "No symbol provided.";
  const q = await getQuoteSummary(sym);
  if (!q) return `${sym}: financials unavailable right now.`;
  const fd = section(q, "financialData") ?? {};
  const income = list(q, "incomeStatementHistory").slice(-2);
  const balance = list(q, "balanceSheetHistory").slice(-1)[0] ?? {};
  const cashflow = list(q, "cashflowStatementHistory").slice(-1)[0] ?? {};

  const lines: string[] = [`Fundamentals for ${sym}:`];
  for (const row of income) {
    const year = str(row.endDate) ?? "";
    lines.push(
      `${year}: revenue ${big(num(row.totalRevenue))}, gross profit ${big(num(row.grossProfit))}, operating income ${big(num(row.operatingIncome))}, net income ${big(num(row.netIncome))}.`,
    );
  }
  const margins: string[] = [];
  const pm = num(fd.profitMargins);
  if (pm != null) margins.push(`profit margin ${(pm * 100).toFixed(1)}%`);
  const gm = num(fd.grossMargins);
  if (gm != null) margins.push(`gross margin ${(gm * 100).toFixed(1)}%`);
  const om = num(fd.operatingMargins);
  if (om != null) margins.push(`operating margin ${(om * 100).toFixed(1)}%`);
  if (margins.length) lines.push(`Margins: ${margins.join(", ")}.`);
  const growth: string[] = [];
  const rg = num(fd.revenueGrowth);
  if (rg != null) growth.push(`revenue ${pct(rg * 100)}`);
  const eg = num(fd.earningsGrowth);
  if (eg != null) growth.push(`earnings ${pct(eg * 100)}`);
  if (growth.length) lines.push(`Growth (YoY): ${growth.join(", ")}.`);
  const health: string[] = [];
  const cash = num(fd.totalCash) ?? num(balance.cash);
  const debt = num(fd.totalDebt) ?? num(balance.longTermDebt);
  if (cash != null) health.push(`cash ${big(cash)}`);
  if (debt != null) health.push(`total debt ${big(debt)}`);
  const fcf = num(fd.freeCashflow) ?? num(cashflow.totalCashFromOperatingActivities);
  if (fcf != null) health.push(`free cash flow ${big(fcf)}`);
  const roe = num(fd.returnOnEquity);
  if (roe != null) health.push(`ROE ${(roe * 100).toFixed(1)}%`);
  const dte = num(fd.debtToEquity);
  if (dte != null) health.push(`debt/equity ${dte.toFixed(2)}`);
  const cr = num(fd.currentRatio);
  if (cr != null) health.push(`current ratio ${cr.toFixed(2)}`);
  if (health.length) lines.push(`Balance sheet: ${health.join(", ")}.`);
  if (lines.length === 1) return `${sym}: financials unavailable right now.`;
  return lines.join("\n");
}

/**
 * Valuation for one symbol: analyst price targets and recommendation,
 * P/E (trailing/forward), PEG, price-to-book, EV/EBITDA, beta, EPS and
 * dividend yield + ex-dividend date.
 */
export async function getStockValuation(symbol: string): Promise<string> {
  const sym = cleanSymbol(symbol);
  if (!sym) return "No symbol provided.";
  const q = await getQuoteSummary(sym);
  if (!q) return `${sym}: valuation unavailable right now.`;
  const ks = section(q, "defaultKeyStatistics") ?? {};
  const fd = section(q, "financialData") ?? {};
  const sd = section(q, "summaryDetail") ?? {};

  const lines: string[] = [`Valuation for ${sym}:`];
  const ratios: string[] = [];
  const tpe = num(ks.trailingPE);
  if (tpe != null) ratios.push(`P/E ${tpe.toFixed(1)}`);
  const fpe = num(ks.forwardPE);
  if (fpe != null) ratios.push(`forward P/E ${fpe.toFixed(1)}`);
  const peg = num(ks.pegRatio);
  if (peg != null) ratios.push(`PEG ${peg.toFixed(2)}`);
  const pb = num(ks.priceToBook);
  if (pb != null) ratios.push(`P/B ${pb.toFixed(2)}`);
  const eve = num(ks.enterpriseToEbitda);
  if (eve != null) ratios.push(`EV/EBITDA ${eve.toFixed(1)}`);
  const evr = num(ks.enterpriseToRevenue);
  if (evr != null) ratios.push(`EV/Revenue ${evr.toFixed(1)}`);
  const beta = num(ks.beta);
  if (beta != null) ratios.push(`beta ${beta.toFixed(2)}`);
  if (ratios.length) lines.push(`Ratios: ${ratios.join(", ")}.`);
  const eps: string[] = [];
  const te = num(ks.trailingEps);
  if (te != null) eps.push(`trailing EPS ${te.toFixed(2)}`);
  const fe = num(ks.forwardEps);
  if (fe != null) eps.push(`forward EPS ${fe.toFixed(2)}`);
  if (eps.length) lines.push(`EPS: ${eps.join(", ")}.`);
  const rec = str(fd.recommendationKey);
  const nAnalysts = num(fd.numberOfAnalystOpinions);
  const tMean = num(fd.targetMeanPrice);
  const tHigh = num(fd.targetHighPrice);
  const tLow = num(fd.targetLowPrice);
  if (rec || tMean != null) {
    lines.push(
      `Analysts: ${rec ?? "no recommendation"}${nAnalysts != null ? ` (${nAnalysts} analysts)` : ""}` +
        (tMean != null ? `, mean target ${fmt(tMean)} (range ${fmt(tLow)} – ${fmt(tHigh)})` : "") +
        ".",
    );
  }
  const div = num(ks.dividendYield) ?? num(sd.dividendYield);
  const exDate = str(sd.exDividendDate);
  if (div != null || exDate) {
    lines.push(
      `Dividend: yield ${div != null ? `${(div * 100).toFixed(2)}%` : "—"}${exDate ? `, ex-dividend ${exDate}` : ""}.`,
    );
  }
  if (lines.length === 1) return `${sym}: valuation unavailable right now.`;
  return lines.join("\n");
}

/**
 * Earnings for one symbol: next earnings date, and the last few quarters
 * with actual vs estimated EPS (surprise) and revenue.
 */
export async function getStockEarnings(symbol: string): Promise<string> {
  const sym = cleanSymbol(symbol);
  if (!sym) return "No symbol provided.";
  const q = await getQuoteSummary(sym);
  if (!q) return `${sym}: earnings data unavailable right now.`;
  const lines: string[] = [`Earnings for ${sym}:`];
  const cal = section(q, "calendarEvents") ?? {};
  const dates = cal.earningsDate;
  if (Array.isArray(dates) && dates.length) {
    const d = dates.map((x) => str(x)).filter(Boolean);
    if (d.length) lines.push(`Next earnings: ${d.join(" – ")}.`);
  }
  const earnings = section(q, "earnings") ?? {};
  const quarters = nestedList(earnings, "earningsChart", "quarterly").slice(-4);
  for (const qq of quarters) {
    const date = str(qq.date) ?? "";
    const actual = num(qq.actual);
    const estimate = num(qq.estimate);
    const surprise =
      actual != null && estimate != null && estimate !== 0
        ? ((actual - estimate) / Math.abs(estimate)) * 100
        : null;
    lines.push(
      `${date}: EPS actual ${fmt(actual)} vs estimate ${fmt(estimate)}${surprise != null ? ` (${pct(surprise)} surprise)` : ""}.`,
    );
  }
  const frev = nestedList(earnings, "financialsChart", "quarterly").slice(-4);
  for (const qq of frev) {
    const date = str(qq.date) ?? "";
    lines.push(`${date}: revenue ${big(num(qq.revenue))}, earnings ${big(num(qq.earnings))}.`);
  }
  if (lines.length === 1) return `${sym}: earnings data unavailable right now.`;
  return lines.join("\n");
}

/**
 * Peer comparison for one symbol: the stock plus its same-sector peers
 * (from the app's competitor matching), each with price, today's change,
 * P/E and market cap, so the agent can say whether the stock is cheap
 * or expensive vs its peers.
 */
export async function getStockPeers(symbol: string): Promise<string> {
  const sym = cleanSymbol(symbol);
  if (!sym) return "No symbol provided.";
  const peers = await getCompetitors(sym, 5);
  const all = [sym, ...(peers ?? []).map((p) => p.symbol)];
  const rows = await Promise.all(
    all.map(async (s) => ({ symbol: s, stats: await getStats(s) })),
  );
  const lines: string[] = [`Peer comparison for ${sym}:`];
  for (const { symbol: s, stats } of rows) {
    if (!stats || stats.price == null) continue;
    const change =
      stats.price != null && stats.prevClose != null
        ? ((stats.price - stats.prevClose) / stats.prevClose) * 100
        : null;
    lines.push(
      `${s === sym ? "★ " : ""}${s}: ${fmt(stats.price)} ${stats.currency} (${pct(change)}), P/E ${fmt(stats.pe)}, market cap ${big(stats.marketCap)}.`,
    );
  }
  if (lines.length === 1) return `${sym}: peer data unavailable right now.`;
  return lines.join("\n");
}

/** Latest SEC filings (10-K / 10-Q / 8-K) for a US-listed symbol. */
export async function getStockFilings(symbol: string): Promise<string> {
  const sym = cleanSymbol(symbol);
  if (!sym) return "No symbol provided.";
  const result = await getSecFilings(sym, 5);
  if (result.error) return `${sym}: ${result.error}.`;
  if (!result.filings.length) {
    return `${sym}: no SEC filings found (SEC only covers US-listed companies).`;
  }
  const lines = result.filings.map(
    (f) => `• ${f.form} — ${f.filingDate}: ${f.url}`,
  );
  return [`Latest SEC filings for ${sym}:`, ...lines].join("\n");
}

/**
 * Full deep-dive for one symbol: price, financials, valuation, earnings,
 * chart analysis, news and peers in one call (fetched in parallel), so a
 * single "analyze this stock" question gets the complete picture.
 */
export async function analyzeStock(symbol: string): Promise<string> {
  const sym = cleanSymbol(symbol);
  if (!sym) return "No symbol provided.";
  const [quote, financials, valuation, earnings, chart, news, peers] = await Promise.all([
    getStockQuote(sym),
    getStockFinancials(sym),
    getStockValuation(sym),
    getStockEarnings(sym),
    getChartAnalysis(sym),
    getStockNews(sym),
    getStockPeers(sym),
  ]);
  return [
    `=== Full analysis: ${sym} ===`,
    quote,
    "",
    financials,
    "",
    valuation,
    "",
    earnings,
    "",
    chart,
    "",
    news,
    "",
    peers,
  ].join("\n");
}
