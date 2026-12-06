"use client";

import { useEffect, useMemo, useState } from "react";
import { formatInr, usePaperAccount } from "@/lib/paper-trading";
import { cn } from "@/lib/utils";

// Raw /api/stats quote for one symbol: price and prevClose are in the
// stock's native currency, so day P&L converts prevClose to rupees at the
// same live FX rate implied by the INR price (1 for INR stocks).
type PrevCloseQuote = { prevClose: number; currency: string; price: number } | null;

const BAR_COLORS = ["#16a34a", "#2563eb", "#f59e0b", "#8b5cf6", "#ec4899", "#06b6d4", "#f97316", "#64748b"];

function formatPct(n: number): string {
  return `${n.toFixed(1)}%`;
}

export function PortfolioView() {
  const { account, prices, pricesLoading, investedInr, totalInr, pnlInr, refreshPrices } = usePaperAccount();
  const [prevCloses, setPrevCloses] = useState<Record<string, PrevCloseQuote>>({});

  const holdings = useMemo(() => Object.entries(account.holdings), [account.holdings]);
  const symbols = useMemo(() => holdings.map(([s]) => s), [holdings]);
  const symbolsKey = symbols.join(",");

  // Fetch prevClose per held symbol for day P&L.
  useEffect(() => {
    if (symbols.length === 0) {
      setPrevCloses({});
      return;
    }
    let cancelled = false;
    void Promise.all(
      symbols.map(async (sym) => {
        try {
          const res = await fetch(`/api/stats?symbol=${encodeURIComponent(sym)}`);
          const data = (await res.json().catch(() => null)) as {
            prevClose?: number;
            price?: number;
            currency?: string;
          } | null;
          if (
            !res.ok ||
            typeof data?.prevClose !== "number" ||
            !Number.isFinite(data.prevClose) ||
            typeof data?.price !== "number" ||
            !Number.isFinite(data.price) ||
            data.price <= 0
          ) {
            return [sym, null] as const;
          }
          return [
            sym,
            { prevClose: data.prevClose, currency: (data.currency || "USD").toUpperCase(), price: data.price },
          ] as const;
        } catch {
          return [sym, null] as const;
        }
      }),
    ).then((entries) => {
      if (cancelled) return;
      const next: Record<string, PrevCloseQuote> = {};
      for (const [sym, q] of entries) next[sym] = q;
      setPrevCloses(next);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbolsKey]);

  const trades = useMemo(() => [...(account.trades ?? [])].sort((a, b) => b.time - a.time), [account.trades]);

  // prevClose converted to rupees, per symbol (null = unavailable).
  const prevCloseInr = useMemo(() => {
    const out: Record<string, number | null> = {};
    for (const [sym, h] of holdings) {
      const raw = prevCloses[sym];
      const liveInr = prices[sym];
      if (!raw) {
        out[sym] = null;
        continue;
      }
      if (raw.currency === "INR") {
        out[sym] = raw.prevClose;
        continue;
      }
      // FX rate implied by the live INR price vs the native quote price.
      if (liveInr == null || !raw.price) {
        out[sym] = null;
        continue;
      }
      out[sym] = raw.prevClose * (liveInr / raw.price);
    }
    return out;
  }, [holdings, prevCloses, prices]);

  const summary = [
    { label: "Total value", value: formatInr(totalInr), tone: "text-foreground" },
    { label: "Cash", value: formatInr(account.cashInr), tone: "text-foreground" },
    { label: "Invested", value: formatInr(investedInr), tone: "text-foreground" },
    {
      label: "P&L",
      value: `${pnlInr >= 0 ? "+" : ""}${formatInr(pnlInr)}`,
      tone: pnlInr >= 0 ? "text-green-600" : "text-red-600",
    },
  ];

  return (
    <div className="space-y-6 p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold">Portfolio</h2>
        <button
          type="button"
          onClick={() => refreshPrices()}
          disabled={pricesLoading}
          className="rounded-md border border-border bg-card px-3 py-1.5 text-xs font-medium hover:bg-secondary disabled:opacity-50"
        >
          {pricesLoading ? "Refreshing…" : "Refresh prices"}
        </button>
      </div>

      {/* (a) Summary cards */}
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        {summary.map((s) => (
          <div key={s.label} className="rounded-xl border border-border bg-card p-3">
            <div className="text-[14.3px] text-muted-foreground">{s.label}</div>
            <div className={cn("text-lg font-bold", s.tone)}>{s.value}</div>
          </div>
        ))}
      </div>

      {/* (b) Allocation bars */}
      <section>
        <h3 className="text-sm font-semibold">Allocation</h3>
        {holdings.length === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">No holdings yet.</p>
        ) : investedInr <= 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">Allocation unavailable — live prices could not be loaded.</p>
        ) : (
          <div className="mt-2 space-y-2">
            {holdings.map(([sym, h], i) => {
              const live = prices[sym];
              const value = live != null ? live * h.qty : 0;
              const share = investedInr > 0 ? value / investedInr : 0;
              const color = BAR_COLORS[i % BAR_COLORS.length];
              return (
                <div key={sym} className="flex items-center gap-2 text-xs">
                  <span className="w-24 shrink-0 truncate font-mono font-semibold">{sym}</span>
                  <div className="h-2.5 min-w-0 flex-1 overflow-hidden rounded-full bg-secondary">
                    <div className="h-full rounded-full" style={{ width: `${Math.min(100, share * 100)}%`, backgroundColor: color }} />
                  </div>
                  <span className="w-12 shrink-0 text-right font-mono text-muted-foreground">
                    {live != null ? formatPct(share * 100) : "unavailable"}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* (c) Holdings table */}
      <section>
        <h3 className="text-sm font-semibold">Holdings</h3>
        {holdings.length === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">No holdings yet.</p>
        ) : (
          <div className="mt-2 overflow-x-auto rounded-xl border border-border">
            <table className="w-full min-w-[832px] text-left text-sm">
              <thead>
                <tr className="border-b border-border bg-card text-xs text-muted-foreground">
                  <th className="px-3 py-2 font-medium">Symbol</th>
                  <th className="px-3 py-2 text-right font-medium">Qty</th>
                  <th className="px-3 py-2 text-right font-medium">Avg price</th>
                  <th className="px-3 py-2 text-right font-medium">Live price</th>
                  <th className="px-3 py-2 text-right font-medium">Value</th>
                  <th className="px-3 py-2 text-right font-medium">P&amp;L</th>
                  <th className="px-3 py-2 text-right font-medium">Day P&amp;L</th>
                </tr>
              </thead>
              <tbody>
                {holdings.map(([sym, h]) => {
                  const live = prices[sym];
                  const value = live != null ? live * h.qty : null;
                  const pnl = value != null ? value - h.avgPriceInr * h.qty : null;
                  const pc = prevCloseInr[sym];
                  const dayPnl = live != null && pc != null ? (live - pc) * h.qty : null;
                  const unavailable = "unavailable";
                  return (
                    <tr key={sym} className="border-b border-border/50 last:border-0">
                      <td className="px-3 py-2 font-mono font-semibold">{sym}</td>
                      <td className="px-3 py-2 text-right font-mono">{h.qty}</td>
                      <td className="px-3 py-2 text-right font-mono">{formatInr(h.avgPriceInr)}</td>
                      <td className="px-3 py-2 text-right font-mono">{live != null ? formatInr(live) : unavailable}</td>
                      <td className="px-3 py-2 text-right font-mono">{value != null ? formatInr(value) : unavailable}</td>
                      <td className={cn("px-3 py-2 text-right font-mono", pnl != null && (pnl >= 0 ? "text-green-600" : "text-red-600"))}>
                        {pnl != null ? `${pnl >= 0 ? "+" : ""}${formatInr(pnl)}` : unavailable}
                      </td>
                      <td className={cn("px-3 py-2 text-right font-mono", dayPnl != null && (dayPnl >= 0 ? "text-green-600" : "text-red-600"))}>
                        {dayPnl != null ? `${dayPnl >= 0 ? "+" : ""}${formatInr(dayPnl)}` : unavailable}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* (d) Trade history */}
      <section>
        <h3 className="text-sm font-semibold">Trade history</h3>
        {trades.length === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">No trades yet.</p>
        ) : (
          <ul className="mt-2 space-y-2">
            {trades.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-border bg-card px-3 py-2 text-sm">
                <span
                  className={cn(
                    "inline-flex w-12 justify-center rounded px-1.5 py-0.5 text-[14.3px] font-bold",
                    t.side === "buy" ? "bg-green-600/15 text-green-600" : "bg-red-600/15 text-red-600",
                  )}
                >
                  {t.side === "buy" ? "BUY" : "SELL"}
                </span>
                <span className="font-mono font-semibold">{t.symbol}</span>
                <span className="text-muted-foreground">
                  {t.qty} @ {formatInr(t.priceInr)}
                </span>
                <span className="font-mono font-medium">{formatInr(t.totalInr)}</span>
                <span className="ml-auto text-xs text-muted-foreground">
                  {new Date(t.time).toLocaleString("en-IN", {
                    day: "numeric",
                    month: "short",
                    year: "numeric",
                    hour: "numeric",
                    minute: "2-digit",
                  })}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
