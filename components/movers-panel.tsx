"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { MoverItem, MoverList } from "@/app/api/movers/route";

type Tab = "gainers" | "losers" | "mostActive";
type Region = "US" | "IN";

type MoversResponse = {
  us: MoverList;
  in: MoverList;
};

const TABS: Array<{ id: Tab; label: string }> = [
  { id: "gainers", label: "Gainers" },
  { id: "losers", label: "Losers" },
  { id: "mostActive", label: "Most Active" },
];

function formatMoverPrice(price: number, region: Region): string {
  const num = price.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return region === "IN" ? `₹${num}` : `$${num}`;
}

function MoverRow({ item, region }: { item: MoverItem; region: Region }) {
  return (
    <div className="flex items-center gap-2 border-b border-border px-3 py-2 text-sm last:border-b-0">
      <span className="w-24 shrink-0 truncate font-medium">{item.symbol}</span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground">{item.name}</span>
      <span className="shrink-0 tabular-nums">{formatMoverPrice(item.price, region)}</span>
      <span
        className={cn(
          "w-16 shrink-0 text-right tabular-nums",
          item.changePct >= 0 ? "text-green-600" : "text-red-600",
        )}
      >
        {item.changePct >= 0 ? "+" : ""}
        {item.changePct.toFixed(2)}%
      </span>
    </div>
  );
}

/** Market movers panel: Gainers / Losers / Most Active, US / India toggle. No props. */
export function MoversPanel() {
  const [data, setData] = React.useState<MoversResponse | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [failed, setFailed] = React.useState(false);
  const [region, setRegion] = React.useState<Region>("US");
  const [tab, setTab] = React.useState<Tab>("gainers");

  React.useEffect(() => {
    let cancelled = false;
    fetch("/api/movers")
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<MoversResponse>;
      })
      .then((json) => {
        if (!cancelled) setData(json);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const list = data ? data[region.toLowerCase() as "us" | "in"][tab] : [];
  const source = data ? data[region.toLowerCase() as "us" | "in"].source : null;

  return (
    <div className="w-full rounded-lg border border-border bg-card">
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <h2 className="mr-auto text-sm font-semibold">Market Movers</h2>
        <div className="flex overflow-hidden rounded-md border border-border">
          {(["US", "IN"] as Region[]).map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => setRegion(r)}
              className={cn(
                "px-2.5 py-1 text-xs font-medium",
                region === r ? "bg-primary text-primary-foreground" : "text-muted-foreground",
              )}
            >
              {r === "US" ? "US" : "India"}
            </button>
          ))}
        </div>
      </div>

      <div className="flex gap-1 overflow-x-auto px-3 py-2 whitespace-nowrap">
        {TABS.map((t) => (
          <Button
            key={t.id}
            type="button"
            size="sm"
            variant={tab === t.id ? "default" : "ghost"}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </Button>
        ))}
      </div>

      {loading ? (
        <p className="px-3 py-6 text-center text-sm text-muted-foreground">Loading movers…</p>
      ) : failed || !data ? (
        <p className="px-3 py-6 text-center text-sm text-muted-foreground">
          Movers unavailable — Yahoo did not return data.
        </p>
      ) : list.length === 0 ? (
        <p className="px-3 py-6 text-center text-sm text-muted-foreground">
          No movers available right now.
        </p>
      ) : (
        <div>
          {list.map((item) => (
            <MoverRow key={item.symbol} item={item} region={region} />
          ))}
          {source === "watchlist" && (
            <p className="px-3 py-2 text-[14.3px] text-muted-foreground">
              From a tracked list of liquid stocks — Yahoo&apos;s market-wide screener was
              unreachable.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
