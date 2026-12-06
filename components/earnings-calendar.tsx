"use client";

import { useEffect, useState } from "react";

type EarningsItem = {
  symbol: string;
  earningsDate: number | null;
  earningsHigh: number | null;
  earningsLow: number | null;
};

function daysUntil(ts: number): string {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const d = new Date(ts * 1000);
  const startOfDate = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((startOfDate - startOfToday) / 86400000);
  if (days <= 0) return "today";
  if (days === 1) return "tomorrow";
  return `in ${days} days`;
}

export function EarningsCalendar({ symbols }: { symbols: string[] }) {
  const [items, setItems] = useState<EarningsItem[] | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (symbols.length === 0) {
      setItems([]);
      return;
    }
    let cancelled = false;
    setItems(null);
    setError(false);
    fetch(`/api/earnings?symbols=${encodeURIComponent(symbols.join(","))}`)
      .then((res) => {
        if (!res.ok) throw new Error("earnings unavailable");
        return res.json() as Promise<{ items: EarningsItem[] }>;
      })
      .then((data) => {
        if (!cancelled) setItems(data.items ?? []);
      })
      .catch(() => {
        if (!cancelled) setError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [symbols.join(",")]);

  const dated = (items ?? [])
    .filter((i) => i.earningsDate !== null)
    .sort((a, b) => (a.earningsDate as number) - (b.earningsDate as number));
  const undated = (items ?? []).filter((i) => i.earningsDate === null);
  const sorted = [...dated, ...undated];

  return (
    <div className="rounded-xl border border-border bg-card p-3">
      <div className="mb-2 flex items-center justify-between">
        <h3 className="text-sm font-semibold text-foreground">Earnings Calendar</h3>
      </div>
      {items === null && !error && (
        <p className="py-2 text-sm text-muted-foreground">Loading earnings…</p>
      )}
      {error && <p className="py-2 text-sm text-muted-foreground">Earnings unavailable</p>}
      {items !== null && !error && dated.length === 0 && (
        <p className="py-2 text-sm text-muted-foreground">No upcoming earnings found</p>
      )}
      {items !== null && !error && sorted.length > 0 && (
        <ul className="divide-y divide-border">
          {sorted.map((item) => (
            <li key={item.symbol} className="flex items-center justify-between gap-2 py-2">
              <span className="shrink-0 font-mono text-sm font-semibold text-foreground">
                {item.symbol}
              </span>
              {item.earningsDate !== null ? (
                <span className="min-w-0 text-right text-sm text-muted-foreground">
                  {new Date(item.earningsDate * 1000).toLocaleDateString(undefined, {
                    weekday: "short",
                    month: "short",
                    day: "numeric",
                    year: "numeric",
                  })}{" "}
                  <span className="text-foreground">· {daysUntil(item.earningsDate)}</span>
                </span>
              ) : (
                <span className="text-sm text-muted-foreground">date unavailable</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
