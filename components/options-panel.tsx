"use client";

import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";

type OptionRow = {
  strike: number | null;
  lastPrice: number | null;
  bid: number | null;
  ask: number | null;
  volume: number | null;
  openInterest: number | null;
  impliedVolatility: number | null;
};

type OptionsResponse = {
  symbol: string;
  currentPrice: number | null;
  expirationDates: number[];
  expirationDate: number;
  calls: OptionRow[];
  puts: OptionRow[];
};

function fmtMoney(v: number | null): string {
  return v == null ? "—" : v.toFixed(2);
}

function fmtInt(v: number | null): string {
  return v == null ? "—" : Math.round(v).toLocaleString("en-US");
}

function fmtIv(v: number | null): string {
  return v == null ? "—" : `${(v * 100).toFixed(1)}%`;
}

function fmtExpiry(ts: number): string {
  return new Date(ts * 1000).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function OptionTable({
  title,
  rows,
  atmStrike,
}: {
  title: string;
  rows: OptionRow[];
  atmStrike: number | null;
}) {
  return (
    <div>
      <h3 className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">{title}</h3>
      <div className="overflow-x-auto rounded-md border border-border">
        <table className="w-full min-w-[728px] text-sm">
          <thead>
            <tr className="border-b border-border text-left text-xs text-muted-foreground">
              <th className="px-3 py-2 font-medium">Strike</th>
              <th className="px-3 py-2 text-right font-medium">Last</th>
              <th className="px-3 py-2 text-right font-medium">Bid</th>
              <th className="px-3 py-2 text-right font-medium">Ask</th>
              <th className="px-3 py-2 text-right font-medium">Vol</th>
              <th className="px-3 py-2 text-right font-medium">OI</th>
              <th className="px-3 py-2 text-right font-medium">IV</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const isAtm = atmStrike != null && r.strike != null && r.strike === atmStrike;
              return (
                <tr key={`${r.strike ?? "?"}-${i}`} className="border-b border-border last:border-0">
                  <td
                    className={cn(
                      "px-3 py-1.5 tabular-nums",
                      isAtm && "font-bold underline underline-offset-2",
                    )}
                  >
                    {fmtMoney(r.strike)}
                    {isAtm && <span className="ml-1.5 text-[13px] font-medium text-muted-foreground">ATM</span>}
                  </td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{fmtMoney(r.lastPrice)}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{fmtMoney(r.bid)}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{fmtMoney(r.ask)}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{fmtInt(r.volume)}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{fmtInt(r.openInterest)}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{fmtIv(r.impliedVolatility)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/**
 * Options chain panel for one symbol. Fetches /api/options (Yahoo Finance
 * options chain); the expiry picker refetches that expiry. The strike
 * nearest the current price is marked ATM. Symbols with no listed options
 * (common for Indian stocks) get an honest "unavailable" message.
 */
export function OptionsPanel({ symbol }: { symbol: string }) {
  const [data, setData] = useState<OptionsResponse | null>(null);
  const [selectedDate, setSelectedDate] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // New symbol: reset the expiry picker.
  useEffect(() => {
    setSelectedDate(null);
    setData(null);
  }, [symbol]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    const params = new URLSearchParams({ symbol });
    if (selectedDate != null) params.set("date", String(selectedDate));
    fetch(`/api/options?${params.toString()}`)
      .then(async (res) => {
        if (!res.ok) {
          const json = (await res.json().catch(() => null)) as { error?: string } | null;
          throw new Error(json?.error || `HTTP ${res.status}`);
        }
        return (await res.json()) as OptionsResponse;
      })
      .then((json) => {
        if (cancelled) return;
        setData(json);
        if (selectedDate == null && json.expirationDate) {
          setSelectedDate(json.expirationDate);
        }
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setData(null);
        setError(e instanceof Error ? e.message : "Options unavailable");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [symbol, selectedDate]);

  // Strike nearest the current price, across both sides of the chain.
  const atmStrike = (() => {
    if (!data || data.currentPrice == null) return null;
    const strikes = [...data.calls, ...data.puts]
      .map((r) => r.strike)
      .filter((s): s is number => s != null);
    if (strikes.length === 0) return null;
    return strikes.reduce((best, s) =>
      Math.abs(s - (data.currentPrice as number)) < Math.abs(best - (data.currentPrice as number)) ? s : best,
    );
  })();

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-medium">
          Options · {symbol}
          {data?.currentPrice != null && (
            <span className="ml-2 font-normal text-muted-foreground">
              ${data.currentPrice.toFixed(2)}
            </span>
          )}
        </h2>
        {data && data.expirationDates.length > 0 && (
          <label className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
            Expiry
            <select
              value={selectedDate ?? data.expirationDate}
              onChange={(e) => setSelectedDate(Number(e.target.value))}
              className="h-9 rounded-md border border-input bg-background px-3 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {data.expirationDates.map((ts) => (
                <option key={ts} value={ts}>
                  {fmtExpiry(ts)}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      {loading && !data && (
        <p className="py-6 text-center text-sm text-muted-foreground">Loading options chain…</p>
      )}
      {error && (
        <p className="rounded-md border border-border bg-secondary/50 px-3 py-3 text-sm text-muted-foreground">
          {error.includes("unavailable")
            ? "Options unavailable for this symbol"
            : `Options unavailable — ${error}`}
        </p>
      )}
      {data && data.calls.length === 0 && data.puts.length === 0 && !loading && (
        <p className="py-6 text-center text-sm text-muted-foreground">
          Options unavailable for this symbol
        </p>
      )}
      {data && (data.calls.length > 0 || data.puts.length > 0) && (
        <div className="flex flex-col gap-4">
          <OptionTable title="Calls" rows={data.calls} atmStrike={atmStrike} />
          <OptionTable title="Puts" rows={data.puts} atmStrike={atmStrike} />
        </div>
      )}
      <p className="text-[14.3px] text-muted-foreground">
        Yahoo Finance data, delayed ~15 min · IV is implied volatility · ATM marks the strike nearest the
        current price
      </p>
    </div>
  );
}
