"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { cn } from "@/lib/utils";
import {
  closePerpPosition,
  isLiquidated,
  liquidatePerpPosition,
  openPerpPosition,
  perpLiqPrice,
  perpPnlUsd,
  useBetifyPaper,
} from "@/lib/betify-paper";

const PERP_COINS = [
  { symbol: "SOL", name: "Solana", yahooSymbol: "SOL-USD" },
  { symbol: "BTC", name: "Bitcoin", yahooSymbol: "BTC-USD" },
  { symbol: "ETH", name: "Ethereum", yahooSymbol: "ETH-USD" },
] as const;

const LEVERS = [1, 2, 3, 5, 10];
const POLL_MS = 20_000;

type CoinQuote = { symbol: string; name: string; iconUrl: string; price: number | null };

function fmtUsd(n: number): string {
  return `$${n.toLocaleString("en-US", { maximumFractionDigits: 2, minimumFractionDigits: 2 })}`;
}

function fmtPrice(p: number | null | undefined): string {
  if (p == null) return "—";
  return p >= 1000
    ? `$${p.toLocaleString("en-US", { maximumFractionDigits: 2 })}`
    : `$${p.toLocaleString("en-US", { maximumFractionDigits: 4 })}`;
}

/**
 * Perps — SIMULATED trading on SOL / BTC / ETH.
 *
 * Long or short with 1–10x leverage, sized in USD, priced off live
 * Yahoo prices (/api/coins). Margin is locked from a $10,000
 * simulated balance; positions liquidate at the simplified
 * liquidation price (entry ± 1/leverage). No on-chain transaction
 * is sent: real on-chain perps (Drift Protocol) need devnet SOL
 * for account setup and fees, and the devnet faucet is capped, so
 * execution is simulated until SOL is available.
 */
export function PerpsTrading() {
  const paper = useBetifyPaper();
  const [prices, setPrices] = useState<Record<string, CoinQuote>>({});
  const [pricesLoading, setPricesLoading] = useState(true);
  const [symbol, setSymbol] = useState<string>("SOL");
  const [side, setSide] = useState<"long" | "short">("long");
  const [leverage, setLeverage] = useState(3);
  const [size, setSize] = useState("100");
  const [error, setError] = useState<string | null>(null);
  const [justOpened, setJustOpened] = useState<string | null>(null);
  const [closingId, setClosingId] = useState<string | null>(null);

  const loadPrices = useCallback(async () => {
    try {
      const res = await fetch("/api/coins");
      const data = (await res.json()) as { quotes?: CoinQuote[] };
      if (Array.isArray(data.quotes)) {
        const map: Record<string, CoinQuote> = {};
        for (const q of data.quotes) map[q.symbol] = q;
        setPrices(map);
      }
    } catch {
      // keep last prices
    } finally {
      setPricesLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPrices();
    const tick = () => {
      if (document.visibilityState === "hidden") return;
      void loadPrices();
    };
    const t = setInterval(tick, POLL_MS);
    return () => clearInterval(t);
  }, [loadPrices]);

  const entry = prices[symbol]?.price ?? null;
  const sizeNum = useMemo(() => {
    const n = parseFloat(size);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }, [size]);
  const margin = sizeNum / leverage;
  const liq = entry !== null ? perpLiqPrice(side, entry, leverage) : null;

  const openPositions = useMemo(
    () => paper.perpPositions.filter((p) => p.status === "open"),
    [paper.perpPositions],
  );
  const closedPositions = useMemo(
    () =>
      paper.perpPositions
        .filter((p) => p.status !== "open")
        .slice(0, 10),
    [paper.perpPositions],
  );

  // Auto-liquidation check whenever prices refresh.
  const positionsRef = useRef(openPositions);
  positionsRef.current = openPositions;
  const pricesRef = useRef(prices);
  pricesRef.current = prices;
  useEffect(() => {
    for (const pos of positionsRef.current) {
      const mark = pricesRef.current[pos.symbol]?.price;
      if (mark == null) continue;
      if (isLiquidated(pos, mark)) {
        liquidatePerpPosition(pos.id, mark);
      }
    }
  }, [prices]);

  function openPosition() {
    if (entry === null || sizeNum <= 0) return;
    setError(null);
    setJustOpened(null);
    const coin = PERP_COINS.find((c) => c.symbol === symbol)!;
    try {
      const pos = openPerpPosition({
        symbol,
        name: coin.name,
        side,
        leverage,
        sizeUsd: sizeNum,
        marginUsd: margin,
        entryPrice: entry,
      });
      setJustOpened(pos.id);
      paper.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function closePosition(id: string) {
    const pos = paper.perpPositions.find((p) => p.id === id);
    if (!pos) return;
    const mark = prices[pos.symbol]?.price;
    if (mark == null) {
      setError("No live price right now — try again in a moment.");
      return;
    }
    setClosingId(id);
    try {
      closePerpPosition(id, mark);
      paper.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setClosingId(null);
    }
  }

  const selected = PERP_COINS.find((c) => c.symbol === symbol)!;

  return (
    <div className="h-full overflow-y-auto bg-background px-3 py-4 sm:px-4">
      <div className="mx-auto w-full max-w-2xl">
        <div className="mb-3 flex items-center gap-2 px-1">
          <h2 className="flex-1 text-base font-bold">Perps — simulated</h2>
          <Badge variant="secondary">simulated</Badge>
          <span className="text-sm tabular-nums text-muted-foreground">
            Balance {fmtUsd(paper.perpBalance)}
          </span>
        </div>
        <p className="mb-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400">
          Simulated, not on-chain: real Drift perps need devnet SOL for account setup and
          fees, and the devnet faucet is capped right now. Prices are live; execution is
          a simulation.
        </p>

        <Card className="mb-3 py-0">
          <CardContent className="px-4 py-3.5">
            <div className="mb-3 grid grid-cols-3 gap-2">
              {PERP_COINS.map((c) => {
                const q = prices[c.symbol];
                const active = symbol === c.symbol;
                return (
                  <button
                    key={c.symbol}
                    type="button"
                    onClick={() => setSymbol(c.symbol)}
                    className={cn(
                      "rounded-lg border px-2 py-2 text-left transition-colors",
                      active ? "border-primary bg-primary/5" : "border-border hover:bg-secondary",
                    )}
                  >
                    <span className="flex items-center gap-1.5">
                      {q?.iconUrl ? (
                        <img src={q.iconUrl} alt="" className="h-5 w-5 rounded-full object-cover" loading="lazy" />
                      ) : null}
                      <span className="text-sm font-bold">{c.symbol}</span>
                    </span>
                    <span className="block text-xs tabular-nums text-muted-foreground">
                      {pricesLoading ? "…" : fmtPrice(q?.price)}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="mb-3 grid grid-cols-2 gap-2">
              <Button
                type="button"
                className={cn(
                  "h-11 text-base font-bold",
                  side === "long" ? "bg-emerald-600 hover:bg-emerald-700" : "",
                )}
                variant={side === "long" ? "default" : "outline"}
                onClick={() => setSide("long")}
              >
                Long
              </Button>
              <Button
                type="button"
                className={cn(
                  "h-11 text-base font-bold",
                  side === "short" ? "bg-red-500 hover:bg-red-600" : "",
                )}
                variant={side === "short" ? "default" : "outline"}
                onClick={() => setSide("short")}
              >
                Short
              </Button>
            </div>

            <div className="mb-3">
              <label className="mb-1 block text-xs font-medium text-muted-foreground">
                Leverage
              </label>
              <div className="flex gap-1.5">
                {LEVERS.map((l) => (
                  <Button
                    key={l}
                    type="button"
                    variant={leverage === l ? "default" : "outline"}
                    size="sm"
                    className="h-9 flex-1"
                    onClick={() => setLeverage(l)}
                  >
                    {l}x
                  </Button>
                ))}
              </div>
            </div>

            <div className="mb-3">
              <label className="mb-1 block text-xs font-medium text-muted-foreground">
                Size (USD)
              </label>
              <Input
                inputMode="decimal"
                value={size}
                onChange={(e) => setSize(e.target.value.replace(/[^0-9.]/g, ""))}
                placeholder="100"
              />
            </div>

            <div className="mb-3 rounded-md bg-muted px-3 py-2 text-sm">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Entry price</span>
                <span className="font-semibold tabular-nums">{fmtPrice(entry)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Margin required</span>
                <span className="tabular-nums">{sizeNum > 0 ? fmtUsd(margin) : "—"}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Liquidation price (approx.)</span>
                <span className="tabular-nums">{liq !== null && sizeNum > 0 ? fmtPrice(liq) : "—"}</span>
              </div>
            </div>

            {error ? <p className="mb-2 text-sm text-destructive">{error}</p> : null}
            {justOpened ? (
              <p className="mb-2 text-sm text-emerald-600">
                Position opened — {side} {leverage}x {selected.symbol} {fmtUsd(sizeNum)}.
              </p>
            ) : null}
            <Button
              type="button"
              className={cn("h-11 w-full", side === "long" ? "bg-emerald-600 hover:bg-emerald-700" : "bg-red-500 hover:bg-red-600")}
              disabled={entry === null || sizeNum <= 0}
              onClick={openPosition}
            >
              Open {side === "long" ? "Long" : "Short"} {leverage}x {selected.symbol}
            </Button>
            <p className="mt-2 text-center text-xs text-muted-foreground">
              Simulated — live Yahoo prices, no on-chain transaction is sent. Real
              Drift perps need devnet SOL, which the faucet isn&apos;t giving out
              right now.
            </p>
          </CardContent>
        </Card>

        <Separator className="my-4" />
        <h2 className="mb-2 px-1 text-base font-bold">Open positions</h2>
        {openPositions.length === 0 ? (
          <p className="px-1 text-sm text-muted-foreground">
            No open positions — pick a coin above and open your first one.
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            {openPositions.map((pos) => {
              const mark = prices[pos.symbol]?.price ?? null;
              const pnl = mark !== null ? perpPnlUsd(pos, mark) : null;
              const pnlPct = pnl !== null ? (pnl / pos.marginUsd) * 100 : null;
              const liqPrice = perpLiqPrice(pos.side, pos.entryPrice, pos.leverage);
              const up = pnl !== null && pnl >= 0;
              return (
                <Card key={pos.id} className="py-0">
                  <CardContent className="px-4 py-3.5">
                    <div className="mb-1 flex items-center gap-2">
                      <Badge variant={pos.side === "long" ? "default" : "secondary"}>
                        {pos.side === "long" ? "LONG" : "SHORT"} {pos.leverage}x
                      </Badge>
                      <span className="text-sm font-bold">{pos.symbol}</span>
                      <span className="text-xs tabular-nums text-muted-foreground">
                        {fmtUsd(pos.sizeUsd)} · margin {fmtUsd(pos.marginUsd)}
                      </span>
                    </div>
                    <div className="mb-1 grid grid-cols-3 gap-2 text-sm tabular-nums">
                      <span>
                        <span className="block text-[14.3px] text-muted-foreground">Entry</span>
                        {fmtPrice(pos.entryPrice)}
                      </span>
                      <span>
                        <span className="block text-[14.3px] text-muted-foreground">Mark</span>
                        {fmtPrice(mark)}
                      </span>
                      <span>
                        <span className="block text-[14.3px] text-muted-foreground">Liq.</span>
                        {fmtPrice(liqPrice)}
                      </span>
                    </div>
                    <div className="mb-2 flex items-center justify-between">
                      <span className={cn("text-base font-bold tabular-nums", pnl === null ? "text-muted-foreground" : up ? "text-emerald-600" : "text-red-500")}>
                        {pnl === null ? "—" : `${up ? "+" : ""}${fmtUsd(pnl)} (${pnlPct !== null ? `${up ? "+" : ""}${pnlPct.toFixed(1)}%` : "—"})`}
                      </span>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-9"
                        disabled={closingId === pos.id || mark === null}
                        onClick={() => void closePosition(pos.id)}
                      >
                        {closingId === pos.id ? <Loader2Icon className="size-4 animate-spin" /> : null}
                        Close
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}

        {closedPositions.length > 0 ? (
          <>
            <h2 className="mb-2 mt-4 px-1 text-base font-bold">Closed</h2>
            <div className="flex flex-col gap-2">
              {closedPositions.map((pos) => {
                const up = (pos.closePnlUsd ?? 0) >= 0;
                return (
                  <Card key={pos.id} className="py-0 opacity-80">
                    <CardContent className="flex items-center gap-2 px-4 py-3">
                      <Badge variant="outline" className="shrink-0">
                        {pos.status === "liquidated" ? "LIQ" : "CLOSED"}
                      </Badge>
                      <span className="min-w-0 flex-1 truncate text-sm font-medium">
                        {pos.side === "long" ? "LONG" : "SHORT"} {pos.leverage}x {pos.symbol}
                      </span>
                      <span className={cn("shrink-0 text-sm font-semibold tabular-nums", up ? "text-emerald-600" : "text-red-500")}>
                        {up ? "+" : ""}
                        {fmtUsd(pos.closePnlUsd ?? 0)}
                      </span>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
