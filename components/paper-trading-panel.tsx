"use client";

import * as React from "react";
import { Cancel01Icon } from "@hugeicons/core-free-icons";
import { Button } from "@/components/ui/button";
import {
  PAPER_STARTING_CASH_INR,
  buyPaper,
  formatInr,
  getPriceInr,
  sellPaper,
  usePaperAccount,
} from "@/lib/paper-trading";
import { cn } from "@/lib/utils";
import { HugeIcon } from "./huge-icon";

function formatPct(v: number): string {
  return `${v >= 0 ? "+" : ""}${v.toFixed(1)}%`;
}

function PctBadge({ value, className }: { value: number; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center rounded-full px-1.5 py-0.5 text-[14.3px] font-semibold tabular-nums",
        value >= 0 ? "bg-green-500/10 text-green-600" : "bg-red-500/10 text-red-600",
        className,
      )}
    >
      {formatPct(value)}
    </span>
  );
}

export function PaperTradingPanel({
  open,
  onClose,
  defaultSymbol,
}: {
  open: boolean;
  onClose: () => void;
  defaultSymbol?: string;
}) {
  const { account, prices, investedInr, totalInr, totalDepositedInr, pnlPct, refreshPrices } = usePaperAccount();
  // Total P&L (₹ and %) measure the same thing: total value vs cash put in.
  // The hook's pnlInr is unrealized-only and stays untouched for the Portfolio view.
  const totalPnlInr = totalInr - totalDepositedInr;
  const [symbol, setSymbol] = React.useState(defaultSymbol ?? "");
  const [tradeMode, setTradeMode] = React.useState<"shares" | "amount">("shares");
  const [qty, setQty] = React.useState("1");
  const [amountInr, setAmountInr] = React.useState("");
  const [quote, setQuote] = React.useState<{ priceInr: number; price: number; currency: string } | null>(null);
  const [quoteLoading, setQuoteLoading] = React.useState(false);
  const [message, setMessage] = React.useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (open && defaultSymbol) setSymbol(defaultSymbol);
  }, [open, defaultSymbol]);

  React.useEffect(() => {
    const sym = symbol.trim().toUpperCase();
    if (!open || !sym) {
      setQuote(null);
      return;
    }
    let cancelled = false;
    setQuoteLoading(true);
    getPriceInr(sym)
      .then((q) => {
        if (!cancelled) setQuote(q);
      })
      .catch(() => {
        if (!cancelled) setQuote(null);
      })
      .finally(() => {
        if (!cancelled) setQuoteLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [symbol, open]);

  React.useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const qtyNum = Math.floor(Number(qty));
  const amountNum = Number(amountInr);
  const tradeValue = tradeMode === "amount" ? amountNum : qtyNum;
  const tradeOpts = tradeMode === "amount" ? ({ by: "amount" } as const) : ({ by: "shares" } as const);
  const estimatedQty = tradeMode === "amount" && quote && Number.isFinite(amountNum) && amountNum > 0 ? amountNum / quote.priceInr : null;
  const cost = quote
    ? tradeMode === "amount"
      ? (Number.isFinite(amountNum) && amountNum > 0 ? amountNum : null)
      : (Number.isFinite(qtyNum) && qtyNum > 0 ? quote.priceInr * qtyNum : null)
    : null;
  const holdings = Object.entries(account.holdings);

  const fmtQty = (n: number) => {
    const rounded = Math.round(n * 1e6) / 1e6;
    return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(6).replace(/\.?0+$/, "");
  };

  const trade = async (side: "buy" | "sell") => {
    setBusy(true);
    setMessage(null);
    try {
      if (side === "buy") {
        const r = await buyPaper(symbol, tradeValue, tradeOpts);
        setMessage({ kind: "ok", text: `Bought ${fmtQty(r.qty)} ${symbol.trim().toUpperCase()} for ${formatInr(r.costInr)}.` });
      } else {
        const r = await sellPaper(symbol, tradeValue, tradeOpts);
        setMessage({ kind: "ok", text: `Sold ${fmtQty(r.qty)} ${symbol.trim().toUpperCase()} for ${formatInr(r.proceedsInr)}.` });
      }
      refreshPrices();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "Trade failed" });
    } finally {
      setBusy(false);
    }
  };

  const sellAll = async (sym: string) => {
    const holding = account.holdings[sym];
    if (!holding) return;
    setBusy(true);
    setMessage(null);
    try {
      const r = await sellPaper(sym, holding.qty);
      setMessage({ kind: "ok", text: `Sold ${holding.qty} ${sym} for ${formatInr(r.proceedsInr)}.` });
      refreshPrices();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "Trade failed" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60]" role="dialog" aria-modal="true" aria-label="Paper Account">
      <button type="button" aria-label="Close Paper Account" className="absolute inset-0 cursor-default bg-black/40" onClick={onClose} />
      <div className="absolute right-0 top-0 flex h-full w-full max-w-md flex-col border-l border-border bg-background shadow-xl">
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <div>
            <h2 className="text-base font-semibold leading-tight">Paper Account</h2>
            <p className="text-[14.3px] text-muted-foreground">Virtual money · live prices</p>
          </div>
          <Button type="button" variant="ghost" size="icon" aria-label="Close Paper Account" onClick={onClose}>
            <HugeIcon icon={Cancel01Icon} size={18} />
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-xl border border-border bg-card p-3">
              <div className="text-[14.3px] font-medium uppercase tracking-wide text-muted-foreground">Total value</div>
              <div className="mt-0.5 truncate text-lg font-bold tabular-nums">{formatInr(totalInr)}</div>
            </div>
            <div className="rounded-xl border border-border bg-card p-3">
              <div className="text-[14.3px] font-medium uppercase tracking-wide text-muted-foreground">Cash</div>
              <div className="mt-0.5 truncate text-lg font-bold tabular-nums">{formatInr(account.cashInr)}</div>
            </div>
            <div className="rounded-xl border border-border bg-card p-3">
              <div className="text-[14.3px] font-medium uppercase tracking-wide text-muted-foreground">Invested</div>
              <div className="mt-0.5 truncate text-lg font-bold tabular-nums">{formatInr(investedInr)}</div>
            </div>
            <div className="rounded-xl border border-border bg-card p-3">
              <div className="text-[14.3px] font-medium uppercase tracking-wide text-muted-foreground">P&amp;L</div>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className={cn("text-lg font-bold tabular-nums", totalPnlInr >= 0 ? "text-green-600" : "text-red-600")}>
                  {totalPnlInr >= 0 ? "+" : ""}
                  {formatInr(totalPnlInr)}
                </span>
                <PctBadge value={pnlPct} />
              </div>
            </div>
          </div>

          <h3 className="mt-6 text-sm font-semibold">Trade</h3>
          <div className="mt-2 flex gap-1 rounded-lg border border-border bg-muted/30 p-1">
            <button
              type="button"
              onClick={() => setTradeMode("shares")}
              className={cn(
                "flex-1 rounded-md px-2 py-1.5 text-xs font-medium transition-colors",
                tradeMode === "shares" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
              )}
            >
              Shares
            </button>
            <button
              type="button"
              onClick={() => setTradeMode("amount")}
              className={cn(
                "flex-1 rounded-md px-2 py-1.5 text-xs font-medium transition-colors",
                tradeMode === "amount" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
              )}
            >
              Amount (₹)
            </button>
          </div>
          <div className="mt-2 flex gap-2">
            <input
              value={symbol}
              onChange={(e) => setSymbol(e.target.value.toUpperCase())}
              placeholder="Symbol (AAPL, RELIANCE.NS)"
              autoComplete="off"
              className="min-w-0 flex-1 rounded-md border border-input bg-background px-2.5 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            {tradeMode === "shares" ? (
              <input
                value={qty}
                onChange={(e) => setQty(e.target.value.replace(/[^0-9]/g, ""))}
                inputMode="numeric"
                placeholder="Qty"
                className="w-24 rounded-md border border-input bg-background px-2.5 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            ) : (
              <input
                value={amountInr}
                onChange={(e) => setAmountInr(e.target.value.replace(/[^0-9.]/g, ""))}
                inputMode="decimal"
                placeholder="Amount ₹"
                className="w-28 rounded-md border border-input bg-background px-2.5 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            )}
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            {quoteLoading
              ? "Fetching live price..."
              : quote
                ? `Live price ${formatInr(quote.priceInr)}${quote.currency !== "INR" ? ` (${quote.currency} ${quote.price.toFixed(2)})` : ""}${
                    tradeMode === "amount"
                      ? (estimatedQty != null ? ` · ${formatInr(amountNum)} ≈ ${fmtQty(estimatedQty)} shares` : "")
                      : (cost != null ? ` · ${qtyNum || 0} shares = ${formatInr(cost)}` : "")
                  }`
                : "Enter a symbol to see its live price in rupees."}
          </p>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              onClick={() => trade("buy")}
              disabled={busy || !quote || !(tradeValue > 0)}
              className="flex-1 rounded-md bg-green-600 px-3 py-2 text-sm font-medium text-white transition-opacity hover:bg-green-700 disabled:opacity-50"
            >
              Buy
            </button>
            <button
              type="button"
              onClick={() => trade("sell")}
              disabled={busy || !quote || !(tradeValue > 0)}
              className="flex-1 rounded-md bg-red-600 px-3 py-2 text-sm font-medium text-white transition-opacity hover:bg-red-700 disabled:opacity-50"
            >
              Sell
            </button>
          </div>
          {message && (
            <p className={cn("mt-2 text-sm", message.kind === "ok" ? "text-green-600" : "text-red-600")}>
              {message.text}
            </p>
          )}

          <h3 className="mt-6 text-sm font-semibold">Holdings</h3>
          {holdings.length === 0 ? (
            <p className="mt-2 text-sm text-muted-foreground">
              No holdings yet. Start with {formatInr(PAPER_STARTING_CASH_INR)} of virtual cash.
            </p>
          ) : (
            <div className="mt-2 space-y-2">
              {holdings.map(([sym, h]) => {
                const cur = prices[sym];
                const value = cur != null ? cur * h.qty : null;
                const pnl = value != null ? value - h.avgPriceInr * h.qty : null;
                const pct = cur != null && h.avgPriceInr > 0 ? ((cur - h.avgPriceInr) / h.avgPriceInr) * 100 : null;
                return (
                  <div key={sym} className="rounded-xl border border-border bg-card p-3">
                    <div className="flex items-center gap-2">
                      <div className="min-w-0 flex-1 truncate text-sm font-semibold">{sym}</div>
                      {pct != null && <PctBadge value={pct} />}
                      <button
                        type="button"
                        onClick={() => sellAll(sym)}
                        disabled={busy}
                        className="shrink-0 rounded-md border border-border px-2 py-1 text-xs font-medium text-muted-foreground hover:text-foreground disabled:opacity-50"
                      >
                        Sell all
                      </button>
                    </div>
                    <div className="mt-1 text-xs leading-relaxed text-muted-foreground">
                      {h.qty} shares · Avg {formatInr(h.avgPriceInr)}
                      {cur != null && (
                        <>
                          {" · "}Now {formatInr(cur)}
                          {value != null && <> · Value {formatInr(value)}</>}
                        </>
                      )}
                      {pnl != null && (
                        <span className={pnl >= 0 ? "text-green-600" : "text-red-600"}>
                          {" · "}
                          {pnl >= 0 ? "+" : ""}
                          {formatInr(pnl)}
                        </span>
                      )}
                    </div>
                    <button type="button" onClick={() => setSymbol(sym)} className="mt-1 text-xs font-medium text-primary hover:underline">
                      Trade this
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
