"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type ScreenerRow = {
  symbol: string;
  name: string | null;
  price: number | null;
  changePct: number | null;
  marketCap: number | null;
  pe: number | null;
  dividendYield: number | null;
  sector: string | null;
};

const SECTORS = [
  "Technology",
  "Healthcare",
  "Financial Services",
  "Energy",
  "Consumer Cyclical",
  "Consumer Defensive",
  "Industrials",
  "Communication Services",
  "Utilities",
  "Real Estate",
  "Basic Materials",
];

const MCAP_OPTIONS = [
  { label: "Any", value: "" },
  { label: "> $1B", value: "1000000000" },
  { label: "> $10B", value: "10000000000" },
  { label: "> $100B", value: "100000000000" },
];

const SORT_OPTIONS = [
  { label: "Top gainers", value: "gainers" },
  { label: "Top losers", value: "losers" },
  { label: "Largest cap", value: "mcap" },
];

const inputCls =
  "h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring";

function fmtPrice(v: number | null): string {
  return v == null ? "—" : v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtPct(v: number | null): string {
  if (v == null) return "—";
  return `${v > 0 ? "+" : ""}${v.toFixed(2)}%`;
}

function fmtMcap(v: number | null): string {
  if (v == null) return "—";
  if (v >= 1e12) return `$${(v / 1e12).toFixed(2)}T`;
  if (v >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
  return `$${Math.round(v).toLocaleString("en-US")}`;
}

function fmtPe(v: number | null): string {
  return v == null ? "—" : v.toFixed(2);
}

function fmtYield(v: number | null): string {
  return v == null ? "—" : `${v.toFixed(2)}%`;
}

/**
 * Stock screener panel. Filters are sent to /api/screener (Yahoo Finance
 * screener); results are real Yahoo quotes, never invented. Tapping a row
 * calls onSelect(symbol) when provided.
 */
export function ScreenerPanel({ onSelect }: { onSelect?: (symbol: string) => void }) {
  const [sector, setSector] = useState("");
  const [minMarketCap, setMinMarketCap] = useState("");
  const [maxPe, setMaxPe] = useState("");
  const [minDividendYield, setMinDividendYield] = useState("");
  const [sort, setSort] = useState("gainers");
  const [rows, setRows] = useState<ScreenerRow[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (sector) params.set("sector", sector);
      if (minMarketCap) params.set("minMarketCap", minMarketCap);
      if (maxPe.trim()) params.set("maxPe", maxPe.trim());
      if (minDividendYield.trim()) params.set("minDividendYield", minDividendYield.trim());
      params.set("sort", sort);
      const res = await fetch(`/api/screener?${params.toString()}`);
      if (!res.ok) {
        const json = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(json?.error || `HTTP ${res.status}`);
      }
      const json = (await res.json()) as ScreenerRow[];
      setRows(Array.isArray(json) ? json : []);
    } catch (e) {
      setRows(null);
      setError(e instanceof Error ? e.message : "Screener unavailable");
    } finally {
      setLoading(false);
    }
  }, [sector, minMarketCap, maxPe, minDividendYield, sort]);

  // Initial load with the default filters (top gainers, any sector).
  useEffect(() => {
    run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-end">
        <label className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-xs text-muted-foreground">Sector</span>
          <select value={sector} onChange={(e) => setSector(e.target.value)} className={inputCls}>
            <option value="">Any sector</option>
            {SECTORS.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-xs text-muted-foreground">Market cap</span>
          <select value={minMarketCap} onChange={(e) => setMinMarketCap(e.target.value)} className={inputCls}>
            {MCAP_OPTIONS.map((o) => (
              <option key={o.label} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-xs text-muted-foreground">Max P/E</span>
          <input
            type="number"
            min={0}
            step="any"
            inputMode="decimal"
            value={maxPe}
            onChange={(e) => setMaxPe(e.target.value)}
            placeholder="Any"
            className={inputCls}
          />
        </label>
        <label className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-xs text-muted-foreground">Min div yield %</span>
          <input
            type="number"
            min={0}
            step="any"
            inputMode="decimal"
            value={minDividendYield}
            onChange={(e) => setMinDividendYield(e.target.value)}
            placeholder="Any"
            className={inputCls}
          />
        </label>
        <label className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-xs text-muted-foreground">Sort</span>
          <select value={sort} onChange={(e) => setSort(e.target.value)} className={inputCls}>
            {SORT_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <Button type="button" onClick={run} disabled={loading} className="shrink-0">
          {loading ? "Searching…" : "Search"}
        </Button>
      </div>

      {loading && rows === null && (
        <p className="py-6 text-center text-sm text-muted-foreground">Searching Yahoo Finance…</p>
      )}
      {error && (
        <p className="rounded-md border border-border bg-secondary/50 px-3 py-3 text-sm text-muted-foreground">
          Screener unavailable — Yahoo Finance did not return results ({error}). Try again in a moment.
        </p>
      )}
      {rows !== null && rows.length === 0 && !loading && !error && (
        <p className="py-6 text-center text-sm text-muted-foreground">No stocks match these filters.</p>
      )}
      {rows !== null && rows.length > 0 && (
        <div className="overflow-x-auto rounded-md border border-border">
          <table className="w-full min-w-[832px] text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs text-muted-foreground">
                <th className="px-3 py-2 font-medium">Symbol</th>
                <th className="px-3 py-2 font-medium">Name</th>
                <th className="px-3 py-2 text-right font-medium">Price</th>
                <th className="px-3 py-2 text-right font-medium">Change</th>
                <th className="px-3 py-2 text-right font-medium">Market cap</th>
                <th className="px-3 py-2 text-right font-medium">P/E</th>
                <th className="px-3 py-2 text-right font-medium">Div yield</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr
                  key={r.symbol}
                  onClick={() => onSelect?.(r.symbol)}
                  className={cn(
                    "border-b border-border last:border-0",
                    onSelect && "cursor-pointer hover:bg-secondary",
                  )}
                >
                  <td className="px-3 py-2 font-medium">{r.symbol}</td>
                  <td className="max-w-[286px] truncate px-3 py-2 text-muted-foreground">
                    {r.name ?? "—"}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">{fmtPrice(r.price)}</td>
                  <td
                    className={cn(
                      "px-3 py-2 text-right tabular-nums",
                      r.changePct != null && (r.changePct >= 0 ? "text-emerald-500" : "text-red-500"),
                    )}
                  >
                    {fmtPct(r.changePct)}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">{fmtMcap(r.marketCap)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{fmtPe(r.pe)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{fmtYield(r.dividendYield)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-[14.3px] text-muted-foreground">
        Yahoo Finance data, delayed ~15 min · market caps are in the quote currency
      </p>
    </div>
  );
}
