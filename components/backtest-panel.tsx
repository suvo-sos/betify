"use client";

import { useEffect, useMemo, useState } from "react";
import { fetchChartSeries, type Candle } from "@/lib/stats";
import { PAPER_STARTING_CASH_INR, formatInr } from "@/lib/paper-trading";
import { cn } from "@/lib/utils";

// Timeframe for the backtest range/interval lookup. (Was imported from
// components/terminal-chart.tsx, which was removed with the Chart view.)
export type TF = "1D" | "1W" | "1M" | "2M" | "3M" | "4M" | "5M" | "6M" | "1Y" | "5Y" | "MAX";

const TF_CONFIG: Record<TF, { range: string; interval: string }> = {
  "1D": { range: "1d", interval: "5m" },
  "1W": { range: "5d", interval: "15m" },
  "1M": { range: "1mo", interval: "1d" },
  "2M": { range: "3mo", interval: "1d" },
  "3M": { range: "3mo", interval: "1d" },
  "4M": { range: "6mo", interval: "1d" },
  "5M": { range: "6mo", interval: "1d" },
  "6M": { range: "6mo", interval: "1d" },
  "1Y": { range: "1y", interval: "1d" },
  "5Y": { range: "5y", interval: "1wk" },
  MAX: { range: "max", interval: "1wk" },
};

type BtTrade = { date: number; side: "buy" | "sell"; price: number; shares: number };

function computeSMA(candles: Candle[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(candles.length).fill(null);
  let sum = 0;
  for (let i = 0; i < candles.length; i++) {
    sum += candles[i].c;
    if (i >= period) sum -= candles[i - period].c;
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

function formatPct(n: number): string {
  return `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`;
}

export function BacktestPanel({ symbol, tf }: { symbol: string; tf: TF }) {
  const [fast, setFast] = useState(20);
  const [slow, setSlow] = useState(50);
  const [candles, setCandles] = useState<Candle[] | null>(null);
  const [currency, setCurrency] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setCandles(null);
    const cfg = TF_CONFIG[tf];
    fetchChartSeries(symbol, cfg.range, cfg.interval)
      .then((series) => {
        if (cancelled) return;
        setCandles(series.candles);
        setCurrency(series.currency);
      })
      .catch(() => {
        if (!cancelled) setError("Backtest unavailable — history could not be loaded.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [symbol, tf]);

  const paramsValid = Number.isInteger(fast) && Number.isInteger(slow) && fast >= 2 && slow >= 3 && fast < slow;

  const result = useMemo(() => {
    if (!candles || candles.length === 0 || !paramsValid) return null;
    if (candles.length < slow) return null;
    const fastSma = computeSMA(candles, fast);
    const slowSma = computeSMA(candles, slow);
    let cash = PAPER_STARTING_CASH_INR;
    let shares = 0;
    let entryPrice: number | null = null;
    const trades: BtTrade[] = [];
    let wins = 0;
    let closed = 0;
    for (let i = 1; i < candles.length; i++) {
      const f = fastSma[i];
      const s = slowSma[i];
      const fp = fastSma[i - 1];
      const sp = slowSma[i - 1];
      if (f == null || s == null || fp == null || sp == null) continue;
      const diff = f - s;
      const prevDiff = fp - sp;
      const price = candles[i].c;
      if (prevDiff <= 0 && diff > 0 && shares === 0) {
        // Fast crosses above slow: buy at the close.
        shares = cash / price;
        cash = 0;
        entryPrice = price;
        trades.push({ date: candles[i].t, side: "buy", price, shares });
      } else if (prevDiff >= 0 && diff < 0 && shares > 0) {
        // Fast crosses below slow: sell at the close.
        cash = shares * price;
        trades.push({ date: candles[i].t, side: "sell", price, shares });
        closed += 1;
        if (entryPrice != null && price > entryPrice) wins += 1;
        shares = 0;
        entryPrice = null;
      }
    }
    const lastClose = candles[candles.length - 1].c;
    const finalValue = cash + shares * lastClose;
    const totalReturn = ((finalValue - PAPER_STARTING_CASH_INR) / PAPER_STARTING_CASH_INR) * 100;
    const firstClose = candles[0].c;
    const buyHold = firstClose ? ((lastClose - firstClose) / firstClose) * 100 : null;
    return {
      trades,
      finalValue,
      totalReturn,
      winRate: closed > 0 ? (wins / closed) * 100 : null,
      closedTrades: closed,
      buyHold,
      fastSma,
      slowSma,
      openShares: shares,
    };
  }, [candles, fast, slow, paramsValid]);

  const tooFew = candles != null && paramsValid && candles.length < slow;

  // Mini-chart geometry (price line + SMA lines + trade markers).
  const chart = useMemo(() => {
    if (!candles || candles.length < 2 || !result) return null;
    const W = 600;
    const H = 180;
    const pad = 8;
    const closes = candles.map((c) => c.c);
    let min = Math.min(...closes);
    let max = Math.max(...closes);
    for (const v of result.fastSma) if (v != null) { if (v < min) min = v; if (v > max) max = v; }
    for (const v of result.slowSma) if (v != null) { if (v < min) min = v; if (v > max) max = v; }
    const span = max - min || 1;
    const x = (i: number) => pad + (i / (candles.length - 1)) * (W - pad * 2);
    const y = (p: number) => pad + ((max - p) / span) * (H - pad * 2);
    const line = (vals: (number | null)[]) =>
      vals
        .map((v, i) => (v == null ? null : `${x(i).toFixed(1)},${y(v).toFixed(1)}`))
        .filter((p): p is string => p != null)
        .join(" ");
    const priceLine = closes.map((c, i) => `${x(i).toFixed(1)},${y(c).toFixed(1)}`).join(" ");
    const markers = result.trades.map((t) => {
      const idx = candles.findIndex((c) => c.t === t.date);
      if (idx < 0) return null;
      return { ...t, cx: x(idx), cy: y(t.price) };
    }).filter((m): m is NonNullable<typeof m> => m != null);
    return { W, H, priceLine, fastLine: line(result.fastSma), slowLine: line(result.slowSma), markers };
  }, [candles, result]);

  return (
    <div className="space-y-4 rounded-xl border border-border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">
          Backtest — {symbol} <span className="font-mono text-xs text-muted-foreground">{tf} · SMA crossover, long-only</span>
        </h3>
        <span className="text-[14.3px] text-muted-foreground">Starting cash {formatInr(PAPER_STARTING_CASH_INR)} · no fees</span>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <label className="text-xs text-muted-foreground">
          Fast SMA
          <input
            type="number"
            min={2}
            value={fast}
            onChange={(e) => setFast(Math.floor(Number(e.target.value)) || 0)}
            className="ml-2 w-20 rounded-md border border-input bg-background px-2 py-1.5 text-sm text-foreground outline-none"
          />
        </label>
        <label className="text-xs text-muted-foreground">
          Slow SMA
          <input
            type="number"
            min={3}
            value={slow}
            onChange={(e) => setSlow(Math.floor(Number(e.target.value)) || 0)}
            className="ml-2 w-20 rounded-md border border-input bg-background px-2 py-1.5 text-sm text-foreground outline-none"
          />
        </label>
        {!paramsValid && (
          <p className="text-xs text-red-600">Fast SMA must be at least 2, slow SMA at least 3, and fast smaller than slow.</p>
        )}
      </div>

      {loading && <p className="text-sm text-muted-foreground">Loading history…</p>}
      {error && !loading && <p className="text-sm text-muted-foreground">{error}</p>}
      {tooFew && !loading && (
        <p className="text-sm text-muted-foreground">
          Backtest unavailable — fewer candles ({candles?.length}) than the slow SMA period ({slow}).
        </p>
      )}

      {!loading && !error && !tooFew && result && (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
            <div className="rounded-lg border border-border bg-background p-3">
              <div className="text-[14.3px] text-muted-foreground">Total return</div>
              <div className={cn("text-base font-bold", result.totalReturn >= 0 ? "text-green-600" : "text-red-600")}>
                {formatPct(result.totalReturn)}
              </div>
            </div>
            <div className="rounded-lg border border-border bg-background p-3">
              <div className="text-[14.3px] text-muted-foreground">Final value</div>
              <div className="text-base font-bold">{formatInr(result.finalValue)}</div>
            </div>
            <div className="rounded-lg border border-border bg-background p-3">
              <div className="text-[14.3px] text-muted-foreground">Trades</div>
              <div className="text-base font-bold">{result.trades.length}</div>
              <div className="text-[14.3px] text-muted-foreground">{result.closedTrades} closed</div>
            </div>
            <div className="rounded-lg border border-border bg-background p-3">
              <div className="text-[14.3px] text-muted-foreground">Win rate</div>
              <div className="text-base font-bold">
                {result.winRate != null ? `${result.winRate.toFixed(1)}%` : "—"}
              </div>
              <div className="text-[14.3px] text-muted-foreground">closed trades only</div>
            </div>
            <div className="rounded-lg border border-border bg-background p-3">
              <div className="text-[14.3px] text-muted-foreground">Buy &amp; hold</div>
              <div className={cn("text-base font-bold", result.buyHold != null && (result.buyHold >= 0 ? "text-green-600" : "text-red-600"))}>
                {result.buyHold != null ? formatPct(result.buyHold) : "—"}
              </div>
              <div className="text-[14.3px] text-muted-foreground">same period</div>
            </div>
          </div>

          {chart && (
            <div>
              <svg viewBox={`0 0 ${chart.W} ${chart.H}`} className="h-auto w-full" role="img" aria-label="Backtest price chart with buy and sell markers">
                <polyline points={chart.priceLine} fill="none" stroke="currentColor" strokeWidth="1.5" opacity="0.85" />
                <polyline points={chart.fastLine} fill="none" stroke="#f59e0b" strokeWidth="1" />
                <polyline points={chart.slowLine} fill="none" stroke="#8b5cf6" strokeWidth="1" />
                {chart.markers.map((m, i) =>
                  m.side === "buy" ? (
                    <polygon
                      key={`${m.date}-${i}`}
                      points={`${m.cx},${m.cy + 12} ${m.cx - 5},${m.cy + 3} ${m.cx + 5},${m.cy + 3}`}
                      fill="#16a34a"
                    >
                      <title>Buy {new Date(m.date).toLocaleDateString()} @ {m.price.toFixed(2)} {currency}</title>
                    </polygon>
                  ) : (
                    <polygon
                      key={`${m.date}-${i}`}
                      points={`${m.cx},${m.cy - 12} ${m.cx - 5},${m.cy - 3} ${m.cx + 5},${m.cy - 3}`}
                      fill="#dc2626"
                    >
                      <title>Sell {new Date(m.date).toLocaleDateString()} @ {m.price.toFixed(2)} {currency}</title>
                    </polygon>
                  ),
                )}
              </svg>
              <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[14.3px] text-muted-foreground">
                <span><span className="text-green-600">▲</span> Buy</span>
                <span><span className="text-red-600">▼</span> Sell</span>
                <span><span className="text-amber-500">—</span> SMA {fast}</span>
                <span><span className="text-violet-500">—</span> SMA {slow}</span>
                {result.openShares > 0 && <span>Open position held to the end</span>}
              </div>
            </div>
          )}

          <div>
            <h4 className="text-xs font-semibold">Trades</h4>
            {result.trades.length === 0 ? (
              <p className="mt-1 text-sm text-muted-foreground">No trades — the fast SMA never crossed the slow SMA in this period.</p>
            ) : (
              <ul className="mt-1 max-h-48 space-y-1 overflow-y-auto">
                {result.trades.map((t, i) => (
                  <li key={`${t.date}-${i}`} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-sm">
                    <span
                      className={cn(
                        "inline-flex w-12 justify-center rounded px-1.5 py-0.5 text-[14.3px] font-bold",
                        t.side === "buy" ? "bg-green-600/15 text-green-600" : "bg-red-600/15 text-red-600",
                      )}
                    >
                      {t.side === "buy" ? "BUY" : "SELL"}
                    </span>
                    <span className="text-muted-foreground">{new Date(t.date).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}</span>
                    <span className="font-mono">
                      {t.price.toFixed(2)} {currency}
                    </span>
                    <span className="text-xs text-muted-foreground">{t.shares.toFixed(4)} shares</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </div>
  );
}
