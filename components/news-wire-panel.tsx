"use client";

import * as React from "react";
import type { WireItem } from "@/app/api/news/wire/route";

function timeAgo(ts: number | null): string {
  if (!ts) return "";
  const s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

// Time filter ranges in ms. "all" = Latest, no filter.
export const TIME_RANGES = [
  ["all", "Latest"],
  ["1h", "Last hour"],
  ["24h", "Last 24 hours"],
  ["7d", "Last 7 days"],
  ["30d", "Last 30 days"],
  ["1y", "Last 1 year"],
] as const;

const RANGE_MS: Record<string, number> = {
  "1h": 60 * 60 * 1000,
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
  "30d": 30 * 24 * 60 * 60 * 1000,
  "1y": 365 * 24 * 60 * 60 * 1000,
};

function inRange(item: WireItem, timeRange: string): boolean {
  if (timeRange === "all") return true;
  if (!item.publishedAt) return false;
  const ms = RANGE_MS[timeRange];
  if (!ms) return true;
  return Date.now() - item.publishedAt <= ms;
}

/**
 * Market news wire: headlines for the selected region, stock, or
 * industry, newest first. No header here — the title lives in the app
 * header, and Refresh lives there too. The panel is just the list, so
 * the news gets the full width. Title, publisher, time and market each
 * get their own colour so they are easy to tell apart at a glance.
 */
export function NewsWirePanel({
  region,
  refreshSignal,
  timeRange,
  symbol,
  symbolName,
  industry,
}: {
  region: string;
  refreshSignal: number;
  timeRange: string;
  symbol: string | null;
  symbolName: string;
  industry: string | null;
}) {
  const [items, setItems] = React.useState<WireItem[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [failed, setFailed] = React.useState(false);

  const load = React.useCallback(async () => {
    setLoading(true);
    try {
      const url = symbol
        ? `/api/news?symbol=${encodeURIComponent(symbol)}&name=${encodeURIComponent(symbolName)}`
        : industry
          ? `/api/news/wire?industry=${encodeURIComponent(industry)}`
          : `/api/news/wire?region=${encodeURIComponent(region)}`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { items?: WireItem[] };
      const list = Array.isArray(json.items) ? json.items : [];
      list.sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0));
      setItems(list);
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, [region, symbol, symbolName, industry]);

  React.useEffect(() => {
    load();
  }, [load, refreshSignal]);

  const visible = items.filter((it) => inRange(it, timeRange));

  return (
    <div className="w-full">
      {loading ? (
        <p className="px-3 py-6 text-center text-sm text-muted-foreground">Loading headlines…</p>
      ) : failed ? (
        <p className="px-3 py-6 text-center text-sm text-muted-foreground">
          News wire unavailable — Yahoo did not return data.
        </p>
      ) : visible.length === 0 ? (
        <p className="px-3 py-6 text-center text-sm text-muted-foreground">
          No headlines in this time range.
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {visible.map((item) => (
            <li key={item.link} className="px-3 py-2.5">
              <a
                href={item.link}
                target="_blank"
                rel="noreferrer"
                className="block text-sm font-medium leading-snug text-foreground hover:underline"
              >
                {item.title}
              </a>
              <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                <span className="font-medium text-sky-600 dark:text-sky-400">{item.publisher || "News"}</span>
                {item.publishedAt ? (
                  <span className="text-emerald-600 dark:text-emerald-400">{timeAgo(item.publishedAt)}</span>
                ) : null}
                {item.symbol ? (
                  <span className="rounded-full bg-amber-100 px-2 py-0.5 font-medium text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
                    {item.symbol}
                  </span>
                ) : null}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
