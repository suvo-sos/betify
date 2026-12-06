"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  BookmarkAdd01Icon,
  ChartLineData02Icon,
  RefreshIcon,
} from "@hugeicons/core-free-icons";
import { Button } from "@/components/ui/button";
import { getAgentModel, loadApiKey, loadKiloApiKey } from "@/lib/ai-settings";
import { getSyncedValue, initSyncedState, setSyncedValue } from "@/lib/app-state";
import { fetchChartSeries, formatCompact, formatPrice, type ChartSeries } from "@/lib/stats";
import { STOCKS, stockBySymbol, yahooUrl, type Stock } from "@/lib/stocks";
import { cn } from "@/lib/utils";
import { HugeIcon } from "./huge-icon";
import { OptionsPanel } from "@/components/options-panel";
import { PriceAlertsPanel } from "@/components/price-alerts-panel";
import { PriceTargetPanel } from "@/components/price-target-panel";
import { SecFilingsPanel } from "@/components/sec-filings-panel";

// ---------------------------------------------------------------------------
// Terminal view — ported from the hosted artifact (vercel-geist), which
// added this as a third view with 24 Bloomberg-style panels. Data comes
// from the repo's own same-origin server routes (/api/terminal for Yahoo
// quoteSummary, /api/chart via fetchChartSeries for price history) —
// never browser-direct Yahoo (no CORS header) and never the TradingView
// iframe (the hosted page's CSP blocks it).
//
// News / AI / M&A / timeline / sentiment panels are honestly unavailable:
// the Sprites gateway connection IDs must never be embedded in a public
// page (anyone viewing the source could copy and spend them) and the
// gateway returned authentication failed from a browser/VM. Those panels
// say so instead of inventing data, until a server-side gateway route or
// a user-supplied key exists.
// ---------------------------------------------------------------------------

type AnyObj = Record<string, unknown>;

// One NDJSON event line from /api/ai (only text/error matter here).
type AiStreamEvent = { t?: string; d?: string };

function raw(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (v && typeof v === "object") {
    const r = (v as AnyObj).raw;
    return typeof r === "number" && Number.isFinite(r) ? r : null;
  }
  return null;
}
function str(v: unknown): string | null {
  return typeof v === "string" && v ? v : null;
}
function fmtNum(v: number | null, digits = 2): string {
  return v == null ? "—" : v.toFixed(digits);
}
function fmtDate(rawTs: number | null): string {
  if (rawTs == null) return "—";
  return new Date(rawTs * 1000).toLocaleDateString("en-US");
}
function fmtPct(v: number | null, digits = 2): string {
  return v == null ? "—" : `${(v * 100).toFixed(digits)}%`;
}

const PEERS: Record<string, string[]> = {
  AAPL: ["MSFT", "GOOGL", "AMZN", "META", "NVDA"],
  MSFT: ["AAPL", "GOOGL", "AMZN", "META", "AVGO"],
  NVDA: ["AMD", "AVGO", "MSFT", "AAPL", "TSLA"],
  TSLA: ["1211.HK", "002594.SZ", "300750.SZ", "AMZN", "NVDA"],
  "0700.HK": ["9988.HK", "3690.HK", "9618.HK", "9888.HK"],
  "9988.HK": ["0700.HK", "9618.HK", "3690.HK", "BABA"],
  "RELIANCE.NS": ["TCS.NS", "HDFCBANK.NS", "INFY.NS", "ICICIBANK.NS"],
  JPM: ["BAC", "V", "MA", "WMT"],
};

function peersFor(stock: Stock): string[] {
  if (PEERS[stock.symbol]) return PEERS[stock.symbol];
  return STOCKS.filter((x) => x.market === stock.market && x.symbol !== stock.symbol)
    .slice(0, 5)
    .map((x) => x.symbol);
}

const INDICES: Array<[string, string]> = [
  ["^GSPC", "S&P 500"],
  ["^DJI", "Dow Jones"],
  ["^IXIC", "Nasdaq"],
  ["^HSI", "Hang Seng"],
  ["^NSEI", "NIFTY 50"],
  ["^BSESN", "Sensex"],
];

const SECTORS: Array<[string, string, string]> = [
  ["XLK", "Technology", "#0E7C61"],
  ["XLF", "Financials", "#0070F3"],
  ["XLE", "Energy", "#B45309"],
  ["XLV", "Health", "#7C3AED"],
  ["XLY", "Consumer Disc.", "#BE185D"],
  ["XLI", "Industrials", "#4D7C0F"],
];

function loadStored<T>(key: string, fallback: T): T {
  try {
    const rawVal = getSyncedValue(key);
    return rawVal ? (JSON.parse(rawVal) as T) : fallback;
  } catch {
    return fallback;
  }
}

function Panel({ no, title, children }: { no?: string; title: string; children: React.ReactNode }) {
  return (
    <article className="min-h-[135.2px] min-w-0 rounded-xl border border-border bg-card p-3">
      <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide">
        {no ? <span className="text-[#287AFF]">{no} · </span> : ""}
        {title}
      </h3>
      <div className="text-[16.9px] leading-relaxed text-muted-foreground">{children}</div>
    </article>
  );
}

// Small icon-first stock chip (h-7): icon + truncated symbol.
function StockChip({
  symbol,
  active,
  onClick,
}: {
  symbol: string;
  active?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "flex h-7 shrink-0 items-center gap-1 rounded-full border px-2 font-mono text-[14.3px]",
        active
          ? "border-[#287AFF] bg-[#287AFF] text-white"
          : "border-border hover:bg-secondary",
      )}
    >
      <HugeIcon icon={ChartLineData02Icon} size={14} className="shrink-0" />
      <span className="max-w-[119.6px] truncate">{symbol}</span>
    </button>
  );
}

function Rows({ rows }: { rows: Array<[string, string]> }) {
  return (
    <table className="w-full text-[16.3px]">
      <tbody>
        {rows.map(([k, v]) => (
          <tr key={k} className="border-b border-border/60 last:border-0">
            <th className="py-1.5 pr-2 text-left text-[14.3px] font-medium uppercase tracking-wide text-muted-foreground">{k}</th>
            <td className="py-1.5 text-right font-mono text-foreground">{v}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Unavail({ what, src, symbol }: { what: string; src: string; symbol: string }) {
  return (
    <div className="rounded-md border border-border bg-secondary/50 p-2.5 text-[16.9px]">
      <b className="text-foreground">Unavailable — no real data returned.</b>
      <br />
      {what} could not be loaded from {src} in this browser. Nothing has been invented to fill this panel.
      <br />
      <a className="text-accent" href={yahooUrl(symbol)} target="_blank" rel="noreferrer">
        Open on Yahoo Finance →
      </a>
    </div>
  );
}

const GW_UNAVAIL =
  "Gateway unavailable. The Sprites gateway credentials are not embedded in this public page (they would be exposed in the source) and earlier live tests returned authentication failed from a browser. This panel needs a server-side gateway route or a user-supplied API key. No data has been invented.";

function GwUnavail() {
  return (
    <div className="rounded-md border border-border bg-secondary/50 p-2.5 text-[16.9px]">
      <b className="text-foreground">Gateway unavailable.</b>
      <br />
      {GW_UNAVAIL}
    </div>
  );
}

function changeOf(series: ChartSeries): { last: number; pct: number | null } {
  const last = series.candles[series.candles.length - 1].c;
  const prev = series.prevClose;
  return { last, pct: prev ? ((last - prev) / prev) * 100 : null };
}

export function TerminalView({
  stock,
  placedSymbols,
  onSelect,
  onOpenChart,
}: {
  stock: Stock;
  placedSymbols: string[];
  onSelect: (stock: Stock) => void;
  onOpenChart: (stock: Stock) => void;
}) {
  const [summary, setSummary] = useState<AnyObj | null>(null);
  const [summaryFailed, setSummaryFailed] = useState(false);
  const [series, setSeries] = useState<ChartSeries | null>(null);
  const [seriesFailed, setSeriesFailed] = useState(false);
  const [peers, setPeers] = useState<Array<{ sym: string; price: number | null }>>([]);
  const [market, setMarket] = useState<Array<{ name: string; last: number | null; pct: number | null }>>([]);
  const [sectors, setSectors] = useState<Array<{ name: string; pct: number | null }>>([]);
  const [watchlist, setWatchlist] = useState<string[]>(() =>
    typeof window === "undefined" ? ["AAPL", "NVDA", "MSFT"] : loadStored("terminal-watchlist", ["AAPL", "NVDA", "MSFT"]),
  );
  // Skip the save once for the value read at mount, so mounting doesn't
  // re-post the cached watchlist to D1.
  const watchlistJustLoadedRef = useRef(true);
  const [aiState, setAiState] = useState<"idle" | "loading" | "done" | "unavailable">("idle");
  const [aiAnalysis, setAiAnalysis] = useState("");
  const [askQ, setAskQ] = useState("");
  const [askOut, setAskOut] = useState<string | null>(null);
  const [askLoading, setAskLoading] = useState(false);
  const [nonce, setNonce] = useState(0);

  // Run one AI task through its dedicated agent and stream the answer back.
  const runAgent = useCallback(async (agent: string, userContent: string, onText: (text: string) => void) => {
    const res = await fetch("/api/ai", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agent, model: getAgentModel(agent), apiKey: loadApiKey() || undefined, kiloApiKey: loadKiloApiKey() || undefined, messages: [{ role: "user", content: userContent }] }),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => null)) as { error?: string } | null;
      throw new Error(data?.error || `Request failed (${res.status})`);
    }
    // /api/ai streams NDJSON events: {"t":"text","d":"..."} deltas carry
    // the answer; tool events are ignored here (only the chat shows them).
    let acc = "";
    const handleEventLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let ev: AiStreamEvent | null = null;
      try {
        ev = JSON.parse(trimmed) as AiStreamEvent;
      } catch {
        return;
      }
      if (!ev) return;
      if (ev.t === "text" && typeof ev.d === "string") {
        acc += ev.d;
        onText(acc);
      } else if (ev?.t === "error") {
        throw new Error(typeof ev.d === "string" && ev.d ? ev.d : "AI request failed.");
      }
    };
    if (!res.body) {
      const textResp = await res.text();
      for (const line of textResp.split("\n")) handleEventLine(line);
      return;
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        handleEventLine(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
      }
    }
    if (buf.trim()) handleEventLine(buf);
  }, []);

  const askAboutStock = useCallback(() => {
    const q = askQ.trim();
    if (!q || askLoading) return Promise.resolve();
    setAskLoading(true);
    setAskOut(null);
    return runAgent("stats", `About ${stock.name} (${stock.symbol}, ${stock.exchange}): ${q}`, (text) => setAskOut(text))
      .catch((err) => setAskOut(`Error: ${err instanceof Error ? err.message : "AI request failed."}`))
      .finally(() => setAskLoading(false));
  }, [askQ, askLoading, runAgent, stock]);

  useEffect(() => {
    // D1 wins: re-apply the synced watchlist once the store loads, so a
    // watchlist edited on another device replaces this device's cache.
    let cancelled = false;
    void initSyncedState().then(() => {
      if (!cancelled) setWatchlist(loadStored("terminal-watchlist", ["AAPL", "NVDA", "MSFT"]));
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (watchlistJustLoadedRef.current) {
      watchlistJustLoadedRef.current = false;
      return;
    }
    setSyncedValue("terminal-watchlist", JSON.stringify(watchlist));
  }, [watchlist]);

  const load = useCallback(async () => {
    const sym = stock.symbol;
    setSummary(null);
    setSummaryFailed(false);
    setSeries(null);
    setSeriesFailed(false);
    // QuoteSummary via same-origin server route.
    try {
      const res = await fetch(`/api/terminal?symbol=${encodeURIComponent(sym)}`);
      if (!res.ok) throw new Error("terminal unavailable");
      const json = (await res.json()) as { summary?: AnyObj };
      if (!json.summary) throw new Error("empty");
      setSummary(json.summary);
    } catch {
      setSummaryFailed(true);
    }
    // 1y price history via the chart server route (technicals + 52w).
    try {
      const s = await fetchChartSeries(sym, "1y", "1d");
      setSeries(s);
    } catch {
      setSeriesFailed(true);
    }
    // Peers: last price each, via the chart server route.
    const peerSyms = peersFor(stock);
    const peerRows = await Promise.all(
      peerSyms.map(async (ps) => {
        try {
          const s = await fetchChartSeries(ps, "5d", "1d");
          return { sym: ps, price: s.candles[s.candles.length - 1].c };
        } catch {
          return { sym: ps, price: null };
        }
      }),
    );
    setPeers(peerRows);
    // Market overview: indices + sector ETFs, via the chart server route.
    const idxRows = await Promise.all(
      INDICES.map(async ([isym, name]) => {
        try {
          const s = await fetchChartSeries(isym, "5d", "1d");
          const { last, pct } = changeOf(s);
          return { name, last, pct };
        } catch {
          return { name, last: null, pct: null };
        }
      }),
    );
    setMarket(idxRows);
    const secRows = await Promise.all(
      SECTORS.map(async ([ssym, name]) => {
        try {
          const s = await fetchChartSeries(ssym, "5d", "1d");
          return { name, pct: changeOf(s).pct };
        } catch {
          return { name, pct: null };
        }
      }),
    );
    setSectors(secRows);
  }, [stock]);

  useEffect(() => {
    setAiState("idle");
    setAskOut("idle");
    load();
  }, [load, nonce]);

  const ap = (summary?.assetProfile ?? {}) as AnyObj;
  const dk = (summary?.defaultKeyStatistics ?? {}) as AnyObj;
  const sd = (summary?.summaryDetail ?? {}) as AnyObj;
  const ce = (summary?.calendarEvents ?? {}) as AnyObj;
  const rt = ((summary?.recommendationTrend as AnyObj)?.trend as AnyObj[] | undefined)?.[0] as AnyObj | undefined;
  const io = ((summary?.institutionOwnership as AnyObj)?.ownershipList as AnyObj[] | undefined) ?? [];
  const qInc = ((summary?.incomeStatementHistoryQuarterly as AnyObj)?.incomeStatementHistory as AnyObj[] | undefined) ?? [];
  const aInc = ((summary?.incomeStatementHistory as AnyObj)?.incomeStatementHistory as AnyObj[] | undefined) ?? [];
  const earningsDate = (ce.earnings as AnyObj | undefined)?.earningsDate as AnyObj[] | undefined;

  // Technicals, computed in-page from real 1y daily closes.
  let technicals: Array<[string, string]> | null = null;
  let contextRows: Array<[string, string]> | null = null;
  if (series && series.candles.length >= 30) {
    const closes = series.candles.map((c) => c.c);
    const last = closes[closes.length - 1];
    const sma = (n: number) => {
      if (closes.length < n) return null;
      let sum = 0;
      for (let i = closes.length - n; i < closes.length; i++) sum += closes[i];
      return sum / n;
    };
    let gains = 0;
    let losses = 0;
    for (let i = closes.length - 15; i < closes.length - 1; i++) {
      const diff = closes[i + 1] - closes[i];
      if (diff > 0) gains += diff;
      else losses -= diff;
    }
    const rsi = losses === 0 ? 100 : 100 - 100 / (1 + (gains / 14) / (losses / 14 || 1));
    const emaArr = (n: number) => {
      const k = 2 / (n + 1);
      let e = closes[0];
      const out = [e];
      for (let i = 1; i < closes.length; i++) {
        e = closes[i] * k + e * (1 - k);
        out.push(e);
      }
      return out;
    };
    const e12 = emaArr(12);
    const e26 = emaArr(26);
    const macd = e12[e12.length - 1] - e26[e26.length - 1];
    technicals = [
      ["Last", formatPrice(last, stock.currency)],
      ["SMA 20", formatPrice(sma(20), stock.currency)],
      ["SMA 50", formatPrice(sma(50), stock.currency)],
      ["SMA 200", formatPrice(sma(200), stock.currency)],
      ["RSI (14)", rsi.toFixed(1)],
      ["MACD", macd.toFixed(2)],
    ];
    const hi = Math.max(...series.candles.map((c) => c.h));
    const lo = Math.min(...series.candles.map((c) => c.l));
    contextRows = [
      ["52-week high (1y data)", formatPrice(hi, stock.currency)],
      ["52-week low", formatPrice(lo, stock.currency)],
      ["Position in range", `${(((last - lo) / (hi - lo)) * 100).toFixed(0)}%`],
      ["Distance from high", `${(((last - hi) / hi) * 100).toFixed(2)}%`],
    ];
  }

  const pickSyms = placedSymbols.length
    ? placedSymbols.slice(0, 10)
    : ["AAPL", "NVDA", "MSFT", "TSLA", "0700.HK", "RELIANCE.NS"];
  const officers = ((ap.companyOfficers as AnyObj[] | undefined) ?? []).slice(0, 3);

  return (
    <div className="h-full overflow-auto bg-background px-3 pb-7 pt-3 sm:px-3.5">
      <div className="mx-auto max-w-[1534px]">
        <div className="mb-3 flex flex-col gap-2">
          <div className="flex items-center justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label="Add to watchlist"
                onClick={() => {
                  if (!watchlist.includes(stock.symbol)) setWatchlist((prev) => [...prev, stock.symbol]);
                }}
                className="h-8 px-2"
              >
                <HugeIcon icon={BookmarkAdd01Icon} size={14} />
                <span className="hidden sm:inline">Watchlist</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label="Open chart"
                onClick={() => onOpenChart(stock)}
                className="h-8 px-2"
              >
                <HugeIcon icon={ChartLineData02Icon} size={14} />
                <span className="hidden sm:inline">Chart</span>
              </Button>
              <Button
                type="button"
                size="sm"
                aria-label="Refresh data"
                onClick={() => setNonce((n) => n + 1)}
                className="h-8 px-2"
              >
                <HugeIcon icon={RefreshIcon} size={14} />
                <span className="hidden sm:inline">Refresh</span>
              </Button>
          </div>
          <div className="flex flex-nowrap gap-1.5 overflow-x-auto pb-0.5 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {pickSyms.map((sym) => {
              const s = stockBySymbol(sym);
              if (!s) return null;
              return <StockChip key={sym} symbol={sym} active={stock.symbol === sym} onClick={() => onSelect(s)} />;
            })}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:gap-3 md:grid-cols-2 xl:grid-cols-3">
          {/* 18 · Market Overview */}
          <Panel no="18" title="Market Overview">
            {market.length ? (
              <Rows rows={market.map((m) => [m.name, m.last == null ? "—" : `${formatPrice(m.last)}${m.pct != null ? ` (${m.pct.toFixed(2)}%)` : ""}`])} />
            ) : (
              <p>Loading indices…</p>
            )}
          </Panel>

          {/* Sector Heatmap */}
          <Panel title="Sector Heatmap">
            <div className="grid grid-cols-3 gap-1.5">
              {sectors.map((s, i) => (
                <div
                  key={s.name}
                  className="rounded-md border p-2 text-center text-xs"
                  style={{ background: `${SECTORS[i][2]}22`, borderColor: `${SECTORS[i][2]}55` }}
                >
                  {s.name}
                  <br />
                  {s.pct == null ? "—" : `${s.pct >= 0 ? "+" : ""}${s.pct.toFixed(2)}%`}
                </div>
              ))}
            </div>
            <p className="mt-2 text-xs">Sector proxies are US sector ETFs (XLK, XLF, XLE, XLV, XLY, XLI) via Yahoo.</p>
          </Panel>

          {/* 19 · Economic Calendar */}
          <Panel no="19" title="Economic Calendar">
            <div className="rounded-md border border-border bg-secondary/50 p-2.5 text-[16.9px]">
              <b className="text-foreground">Unavailable in this browser.</b>
              <br />
              Live economic-calendar data needs a working data gateway. No dates are invented here.
              <br />
              <a className="text-accent" href="https://finance.yahoo.com/calendar/economic/" target="_blank" rel="noreferrer">
                Open Yahoo Economic Calendar →
              </a>
            </div>
          </Panel>

          {/* 3 · Company Profile */}
          <Panel no="3" title="Company Profile">
            {summaryFailed ? (
              <Unavail what="Full profile (description, sector, founded)" src="Yahoo quoteSummary" symbol={stock.symbol} />
            ) : !summary ? (
              <p>Loading…</p>
            ) : (
              <>
                {str(ap.longBusinessSummary) && <p className="mb-2">{ap.longBusinessSummary as string}</p>}
                <Rows
                  rows={[
                    ["Sector", str(ap.sector) ?? "—"],
                    ["Industry", str(ap.industry) ?? "—"],
                    ["HQ", [str(ap.address1), str(ap.city), str(ap.country)].filter(Boolean).join(", ") || "—"],
                    ["Website", str(ap.website) ?? "—"],
                  ]}
                />
                {str(ap.website) && (
                  <a className="text-accent" href={ap.website as string} target="_blank" rel="noreferrer">
                    {ap.website as string}
                  </a>
                )}
              </>
            )}
          </Panel>

          {/* 6 · Key Stats */}
          <Panel no="6" title="Key Stats — People & Owners">
            {summaryFailed ? (
              <Unavail what="Employees / CEO / owners" src="Yahoo quoteSummary" symbol={stock.symbol} />
            ) : !summary ? (
              <p>Loading…</p>
            ) : (
              <>
                <Rows
                  rows={[
                    ["Employees", raw(ap.fullTimeEmployees) != null ? Math.round(raw(ap.fullTimeEmployees)!).toLocaleString("en-US") : "—"],
                    ...officers.map<[string, string]>((o) => [str(o.title) ?? "Officer", str(o.name) ?? "—"]),
                    ["Operates / HQ country", str(ap.country) ?? "—"],
                  ]}
                />
                <p className="mt-2 text-xs">
                  Major owners: see Insider &amp; Institutions panel — Yahoo holder data is shown there when returned.
                </p>
              </>
            )}
          </Panel>

          {/* 23 · 52-Week & All-Time Context */}
          <Panel no="23" title="52-Week & All-Time Context">
            {seriesFailed || !contextRows ? (
              <Unavail what="52-week context" src="Yahoo chart data" symbol={stock.symbol} />
            ) : (
              <>
                <Rows rows={contextRows} />
                <p className="mt-2 text-xs">
                  All-time high requires the “All” range on the Chart view — open the chart and switch range to All for
                  full history.
                </p>
              </>
            )}
          </Panel>

          {/* 1 · News Feed */}
          <Panel no="1" title="News Feed">
            <GwUnavail />
          </Panel>

          {/* 21 · News Sentiment */}
          <Panel no="21" title="News Sentiment">
            <GwUnavail />
          </Panel>

          {/* 2 · AI Company Analysis — answered by the Stats Analyst agent */}
          <Panel no="2" title="AI Company Analysis">
            {aiState === "unavailable" ? (
              <GwUnavail />
            ) : (
              <>
                <p>Plain summary, bull case, bear case and key risks — answered by the Stats Analyst agent.</p>
                <Button
                  type="button"
                  size="sm"
                  disabled={aiState === "loading"}
                  onClick={() => {
                    setAiState("loading");
                    setAiAnalysis("");
                    void runAgent(
                      "stats",
                      `Analyze ${stock.name} (${stock.symbol}, ${stock.exchange}) for an investor. Give: 1) a plain-language summary of the business, 2) the bull case, 3) the bear case, 4) the key risks. Use only facts you are confident about; do not invent live prices or financial numbers — say when a figure is unavailable.`,
                      (text) => setAiAnalysis(text),
                    )
                      .then(() => setAiState("done"))
                      .catch(() => setAiState("unavailable"));
                  }}
                  className="mt-2 h-8"
                >
                  {aiState === "loading" ? "Analyzing..." : aiState === "done" ? "Run again" : "Run AI analysis"}
                </Button>
                {aiState === "loading" && !aiAnalysis && <p className="mt-2 text-sm text-muted-foreground">Thinking...</p>}
                {aiAnalysis && <p className="mt-2 whitespace-pre-wrap text-sm">{aiAnalysis}</p>}
              </>
            )}
          </Panel>

          {/* 20 · AI Ask — answered by the Stats Analyst agent */}
          <Panel no="20" title="AI Ask">
            <p>Ask about the selected stock. Answered by the Stats Analyst agent.</p>
            <input
              className="mt-2 w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-sm text-foreground"
              placeholder="e.g. What drives this company's growth?"
              value={askQ}
              onChange={(e) => setAskQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && askQ.trim() && !askLoading) {
                  e.preventDefault();
                  void askAboutStock();
                }
              }}
            />
            <Button
              type="button"
              size="sm"
              disabled={askLoading || !askQ.trim()}
              onClick={() => void askAboutStock()}
              className="mt-2 h-8"
            >
              {askLoading ? "Thinking..." : "Ask AI"}
            </Button>
            {askLoading && !askOut && <p className="mt-2 text-sm text-muted-foreground">Thinking...</p>}
            {askOut && <p className="mt-2 whitespace-pre-wrap text-sm">{askOut}</p>}
          </Panel>

          {/* 4 · Sales by Quarter */}
          <Panel no="4" title="Sales by Quarter">
            {summaryFailed ? (
              <Unavail what="Quarterly revenue" src="Yahoo quoteSummary" symbol={stock.symbol} />
            ) : !summary ? (
              <p>Loading…</p>
            ) : qInc.length ? (
              <>
                <Rows
                  rows={qInc.slice(0, 4).map<[string, string]>((row) => [
                    str((row.endDate as AnyObj)?.fmt) ?? "Quarter",
                    raw((row.totalRevenue as AnyObj)?.raw) != null ? formatCompact(raw((row.totalRevenue as AnyObj).raw)) : "—",
                  ])}
                />
                <p className="mt-2 text-xs">
                  Q1/Q2/H1/H2 grouping follows the company fiscal calendar on Yahoo — annual trend is in the full
                  financials link.
                </p>
              </>
            ) : (
              <Unavail what="Quarterly revenue" src="Yahoo quoteSummary" symbol={stock.symbol} />
            )}
          </Panel>

          {/* 13 · Financials */}
          <Panel no="13" title="Financials">
            {summaryFailed ? (
              <Unavail what="Financial statements" src="Yahoo quoteSummary" symbol={stock.symbol} />
            ) : !summary ? (
              <p>Loading…</p>
            ) : aInc.length ? (
              <>
                <Rows
                  rows={aInc.slice(0, 4).map<[string, string]>((row) => [
                    str((row.endDate as AnyObj)?.fmt) ?? "Year",
                    `Rev ${raw((row.totalRevenue as AnyObj)?.raw) != null ? formatCompact(raw((row.totalRevenue as AnyObj).raw)) : "—"} · Net ${raw((row.netIncome as AnyObj)?.raw) != null ? formatCompact(raw((row.netIncome as AnyObj).raw)) : "—"}`,
                  ])}
                />
                <p className="mt-2 text-xs">
                  Balance sheet &amp; cash-flow statements were not consistently returned by the free route —{" "}
                  <a
                    className="text-accent"
                    href={`https://finance.yahoo.com/quote/${encodeURIComponent(stock.symbol)}/financials/`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    full statements on Yahoo →
                  </a>
                </p>
              </>
            ) : (
              <Unavail what="Financial statements" src="Yahoo quoteSummary" symbol={stock.symbol} />
            )}
          </Panel>

          {/* 5 · Competitors / Peers */}
          <Panel no="5" title="Competitors / Peers">
            <Rows rows={[["Selected", `${stock.symbol} — ${stock.name}`], ...peers.map<[string, string]>((p) => [p.sym, p.price == null ? "—" : formatPrice(p.price, stock.currency)])]} />
          </Panel>

          {/* 7 · Where Money Is Invested */}
          <Panel no="7" title="Where Money Is Invested">
            {summaryFailed ? (
              <Unavail what="Segments / capex" src="Yahoo quoteSummary" symbol={stock.symbol} />
            ) : !summary ? (
              <p>Loading…</p>
            ) : str(ap.longBusinessSummary) ? (
              <>
                <p className="mb-2">
                  <b className="text-foreground">Business description (segments &amp; operations):</b>
                </p>
                <p>{ap.longBusinessSummary as string}</p>
                <p className="mt-2 text-xs">
                  Detailed segment revenue / capex breakdown was not returned by the free Yahoo route for this ticker.
                </p>
              </>
            ) : (
              <Unavail what="Segment / capex breakdown" src="Yahoo quoteSummary" symbol={stock.symbol} />
            )}
          </Panel>

          {/* 8 · Who Buys Who — M&A */}
          <Panel no="8" title="Who Buys Who — M&A">
            <GwUnavail />
          </Panel>

          {/* 9 · Earnings */}
          <Panel no="9" title="Earnings">
            {summaryFailed ? (
              <Unavail what="Earnings" src="Yahoo quoteSummary" symbol={stock.symbol} />
            ) : !summary ? (
              <p>Loading…</p>
            ) : (
              <>
                <Rows rows={[["Next earnings", earningsDate?.[0] ? fmtDate(raw((earningsDate[0] as AnyObj).raw)) : "—"]]} />
                {!(earningsDate?.[0]) && <p className="mt-1 text-xs">Next earnings date was not returned by the free route.</p>}
                <p className="mt-2 text-xs">
                  EPS history &amp; surprise are shown in Financials when Yahoo returns the earnings module; otherwise
                  unavailable here.
                </p>
              </>
            )}
          </Panel>

          {/* 10 · Analyst Ratings & Targets */}
          <Panel no="10" title="Analyst Ratings & Targets">
            {summaryFailed ? (
              <Unavail what="Analyst ratings" src="Yahoo quoteSummary" symbol={stock.symbol} />
            ) : !summary ? (
              <p>Loading…</p>
            ) : rt ? (
              <>
                <Rows
                  rows={[
                    ["Strong buy", String(rt.strongBuy ?? "—")],
                    ["Buy", String(rt.buy ?? "—")],
                    ["Hold", String(rt.hold ?? "—")],
                    ["Sell", String(rt.sell ?? "—")],
                    ["Strong sell", String(rt.strongSell ?? "—")],
                  ]}
                />
                <p className="mt-2 text-xs">Price targets were not returned by the free route for this ticker.</p>
              </>
            ) : (
              <Unavail what="Analyst ratings" src="Yahoo quoteSummary" symbol={stock.symbol} />
            )}
          </Panel>

          {/* 11 · Insider & Institutions */}
          <Panel no="11" title="Insider & Institutions">
            {summaryFailed ? (
              <Unavail what="Insider / institutional holders" src="Yahoo quoteSummary" symbol={stock.symbol} />
            ) : !summary ? (
              <p>Loading…</p>
            ) : io.length ? (
              <Rows
                rows={io.slice(0, 6).map<[string, string]>((o) => [
                  str(o.organization) ?? "Holder",
                  raw((o.pctHeld as AnyObj)?.raw) != null ? fmtPct(raw((o.pctHeld as AnyObj).raw)) : "—",
                ])}
              />
            ) : (
              <Unavail what="Insider / institutional holders" src="Yahoo quoteSummary" symbol={stock.symbol} />
            )}
          </Panel>

          {/* 12 · Dividends */}
          <Panel no="12" title="Dividends">
            {summaryFailed ? (
              <Unavail what="Dividends" src="Yahoo quoteSummary" symbol={stock.symbol} />
            ) : !summary ? (
              <p>Loading…</p>
            ) : (
              <Rows
                rows={[
                  ["Dividend yield", fmtPct(raw(sd.dividendYield))],
                  ["Annual rate", raw(sd.dividendRate) != null ? String(raw(sd.dividendRate)) : "—"],
                  ["Ex-dividend date", fmtDate(raw(sd.exDividendDate))],
                  ["Payout ratio", fmtPct(raw(sd.payoutRatio), 1)],
                ]}
              />
            )}
          </Panel>

          {/* 14 · Valuation Ratios */}
          <Panel no="14" title="Valuation Ratios">
            {summaryFailed ? (
              <Unavail what="Valuation ratios" src="Yahoo quoteSummary" symbol={stock.symbol} />
            ) : !summary ? (
              <p>Loading…</p>
            ) : (
              (() => {
                const pe = raw(sd.trailingPE) ?? raw(dk.trailingPE);
                const rows: Array<[string, string]> = [];
                if (pe != null) rows.push(["P/E (trailing)", fmtNum(pe)]);
                if (raw(sd.forwardPE) != null) rows.push(["P/E (forward)", fmtNum(raw(sd.forwardPE))]);
                if (raw(dk.priceToBook) != null) rows.push(["P/B", fmtNum(raw(dk.priceToBook))]);
                if (raw(dk.pegRatio) != null) rows.push(["PEG", fmtNum(raw(dk.pegRatio))]);
                if (raw(dk.enterpriseToEbitda) != null) rows.push(["EV/EBITDA", fmtNum(raw(dk.enterpriseToEbitda))]);
                if (raw(dk.enterpriseValue) != null) rows.push(["Enterprise value", formatCompact(raw(dk.enterpriseValue))]);
                return rows.length ? <Rows rows={rows} /> : <Unavail what="Valuation ratios" src="Yahoo quoteSummary" symbol={stock.symbol} />;
              })()
            )}
          </Panel>

          {/* 15 · Technicals */}
          <Panel no="15" title="Technicals — RSI · MACD · MAs">
            {seriesFailed || !technicals ? (
              <Unavail what="Technicals (needs price history)" src="Yahoo chart data" symbol={stock.symbol} />
            ) : (
              <>
                <Rows rows={technicals} />
                <p className="mt-2 text-xs">
                  Computed in-page from 1-year daily closes (Yahoo/Stooq pipeline). Moving averages are also available
                  as SMA/EMA toggles on the chart data model.
                </p>
              </>
            )}
          </Panel>

          {/* 22 · Short Interest */}
          <Panel no="22" title="Short Interest">
            {summaryFailed ? (
              <Unavail what="Short interest" src="Yahoo quoteSummary" symbol={stock.symbol} />
            ) : !summary ? (
              <p>Loading…</p>
            ) : (
              (() => {
                const rows: Array<[string, string]> = [];
                if (raw(dk.shortRatio) != null) rows.push(["Short ratio (days to cover)", fmtNum(raw(dk.shortRatio))]);
                if (raw(dk.shortPercentOfFloat) != null) rows.push(["Short % of float", fmtPct(raw(dk.shortPercentOfFloat))]);
                if (raw(dk.sharesShort) != null) rows.push(["Shares short", formatCompact(raw(dk.sharesShort))]);
                return rows.length ? <Rows rows={rows} /> : <Unavail what="Short interest" src="Yahoo quoteSummary" symbol={stock.symbol} />;
              })()
            )}
          </Panel>

          {/* 24 · Company Timeline */}
          <Panel no="24" title="Company Timeline">
            <GwUnavail />
          </Panel>

          {/* 16 · Watchlist */}
          <Panel no="16" title="Watchlist">
            <p>Saved on this device — tap a ticker to switch the terminal to it.</p>
            <div className="mt-2 flex flex-nowrap gap-1.5 overflow-x-auto pb-0.5 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {watchlist.length ? (
                watchlist.map((sym) => {
                  const s = stockBySymbol(sym);
                  return s ? <StockChip key={sym} symbol={sym} onClick={() => onSelect(s)} /> : null;
                })
              ) : (
                <p>No stocks yet — use + Watchlist.</p>
              )}
            </div>
          </Panel>

          <PriceAlertsPanel symbol={stock.symbol} />

          <OptionsPanel symbol={stock.symbol} />

          <PriceTargetPanel symbol={stock.symbol} />

          <SecFilingsPanel symbol={stock.symbol} />
        </div>
      </div>
    </div>
  );
}
