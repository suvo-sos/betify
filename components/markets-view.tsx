"use client";

import { EarningsCalendar } from "./earnings-calendar";
import { MoversPanel } from "./movers-panel";
import { ScreenerPanel } from "./screener-panel";

const MAJOR_EARNINGS = ["AAPL", "MSFT", "NVDA", "TSLA", "AMZN", "GOOGL", "META", "RELIANCE.NS", "TCS.NS", "INFY.NS"];

export function MarketsView({
  symbols,
  onSelectSymbol,
}: {
  symbols: string[];
  onSelectSymbol: (symbol: string) => void;
}) {
  const earningsSymbols = Array.from(new Set([...symbols, ...MAJOR_EARNINGS])).slice(0, 20);
  return (
    <div className="h-full overflow-y-auto bg-background px-2 py-3 sm:px-4">
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-3">
        <h1 className="text-base font-bold">Markets</h1>
        <MoversPanel />
        <ScreenerPanel onSelect={onSelectSymbol} />
        <EarningsCalendar symbols={earningsSymbols} />
        <p className="text-xs leading-relaxed text-muted-foreground">
          Data: Yahoo Finance (delayed ~15 min). Movers fall back to a tracked list of liquid stocks when
          Yahoo&apos;s market-wide screener is unreachable.
        </p>
      </div>
    </div>
  );
}
