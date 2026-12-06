"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Search01Icon } from "@hugeicons/core-free-icons";
import { HugeIcon } from "@/components/huge-icon";
import { cn } from "@/lib/utils";
import type { AddedCoin, CoinQuote } from "@/lib/coins";

/**
 * Home Page — lists all the coins one by one, with live price and 24h
 * change. Refreshes every 30s. `added` are coins the user added from
 * the Home search bar (priced via /api/coins ?extra=).
 */
export function CoinsHome({ added = [] }: { added?: AddedCoin[] }) {
  const [quotes, setQuotes] = useState<CoinQuote[]>([]);
  const [loading, setLoading] = useState(true);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [query, setQuery] = useState("");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return quotes;
    return quotes.filter(
      (c) =>
        c.name.toLowerCase().includes(q) || c.symbol.toLowerCase().includes(q)
    );
  }, [quotes, query]);

  const extraKey = useMemo(
    () => added.map((c) => c.yahooSymbol).sort().join(","),
    [added]
  );

  const load = useCallback(async () => {
    try {
      const url =
        extraKey.length > 0
          ? `/api/coins?extra=${encodeURIComponent(JSON.stringify(added))}`
          : "/api/coins";
      const res = await fetch(url);
      const data = (await res.json()) as { quotes?: CoinQuote[] };
      if (Array.isArray(data.quotes)) setQuotes(data.quotes);
      setUpdatedAt(Date.now());
    } catch {
      // keep the last quotes on failure
    } finally {
      setLoading(false);
    }
  }, [added, extraKey]);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 30_000);
    return () => clearInterval(t);
  }, [load]);

  function fmtPrice(p: number | null) {
    if (p === null) return "—";
    return p >= 1000
      ? `$${p.toLocaleString("en-US", { maximumFractionDigits: 2 })}`
      : `$${p.toLocaleString("en-US", { maximumFractionDigits: 4 })}`;
  }

  return (
    <div className="h-full overflow-y-auto bg-background px-3 py-4 sm:px-4">
      <div className="mx-auto w-full max-w-2xl">
        <div className="relative mb-3">
          <HugeIcon
            icon={Search01Icon}
            size={16}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search coins…"
            aria-label="Search coins"
            className="h-11 rounded-full pl-9"
          />
        </div>
        {loading && quotes.length === 0 ? (
          <p className="px-1 text-sm text-muted-foreground">Loading coins…</p>
        ) : filtered.length === 0 ? (
          <p className="px-1 text-sm text-muted-foreground">
            No coins match “{query.trim()}”.
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            {filtered.map((q) => {
              const up = q.change24h !== null && q.change24h >= 0;
              return (
                <Card key={q.symbol} className="py-0">
                  <CardContent className="flex items-center gap-3 px-4 py-3.5">
                    {q.iconUrl ? (
                      <img
                        src={q.iconUrl}
                        alt={`${q.name} logo`}
                        className="h-10 w-10 shrink-0 rounded-full object-cover"
                        loading="lazy"
                        onError={(e) => {
                          // If a logo fails to load, fall back to the letter.
                          const img = e.currentTarget;
                          img.style.display = "none";
                          const fallback = img.nextElementSibling as HTMLElement | null;
                          if (fallback) fallback.style.display = "flex";
                        }}
                      />
                    ) : null}
                    <span
                      className={cn(
                        "h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-sm font-bold text-primary",
                        q.iconUrl ? "hidden" : "flex"
                      )}
                    >
                      {q.symbol.slice(0, 2)}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-base font-semibold">
                        {q.name}
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        {q.symbol}/USD
                      </span>
                    </span>
                    <span className="shrink-0 text-right">
                      <span className="block text-base font-semibold tabular-nums">
                        {fmtPrice(q.price)}
                      </span>
                      <span
                        className={cn(
                          "block text-xs font-medium tabular-nums",
                          q.change24h === null
                            ? "text-muted-foreground"
                            : up
                              ? "text-emerald-600"
                              : "text-red-500"
                        )}
                      >
                        {q.change24h === null
                          ? "—"
                          : `${up ? "+" : ""}${q.change24h.toFixed(2)}%`}
                      </span>
                    </span>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}
        {updatedAt ? (
          <p className="mt-3 px-1 text-xs text-muted-foreground">
            Updated {new Date(updatedAt).toLocaleTimeString()}
          </p>
        ) : null}
      </div>
    </div>
  );
}
