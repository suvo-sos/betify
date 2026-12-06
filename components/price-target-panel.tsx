"use client";

import { useEffect, useState } from "react";

/** Yahoo may return a target as a plain number or as { raw: number }. */
function num(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (v && typeof v === "object") {
    const raw = (v as { raw?: unknown }).raw;
    if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  }
  return null;
}

function fmt(v: number | null): string {
  if (v === null) return "—";
  return v.toLocaleString(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 2 });
}

export function PriceTargetPanel({ symbol }: { symbol: string }) {
  const [targets, setTargets] = useState<{
    low: number | null;
    mean: number | null;
    high: number | null;
    median: number | null;
  } | null>(null);
  const [price, setPrice] = useState<number | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoaded(false);
    setTargets(null);
    setPrice(null);
    Promise.all([
      fetch(`/api/terminal?symbol=${encodeURIComponent(symbol)}`).then((r) =>
        r.ok ? (r.json() as Promise<{ summary?: Record<string, unknown> }>) : null,
      ),
      fetch(`/api/stats?symbol=${encodeURIComponent(symbol)}`).then((r) =>
        r.ok ? (r.json() as Promise<{ price?: number }>) : null,
      ),
    ])
      .then(([terminal, stats]) => {
        if (cancelled) return;
        const fd = (terminal?.summary?.financialData ?? {}) as Record<string, unknown>;
        setTargets({
          low: num(fd.targetLowPrice),
          mean: num(fd.targetMeanPrice),
          high: num(fd.targetHighPrice),
          median: num(fd.targetMedianPrice),
        });
        setPrice(typeof stats?.price === "number" ? stats.price : null);
        setLoaded(true);
      })
      .catch(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [symbol]);

  const hasTargets =
    targets !== null && (targets.low !== null || targets.mean !== null || targets.high !== null);
  const lo = targets?.low;
  const hi = targets?.high;
  const mean = targets?.mean;
  const range = lo !== null && lo !== undefined && hi !== null && hi !== undefined && hi > lo ? hi - lo : null;
  const pct = (v: number | null | undefined): number | null =>
    v === null || v === undefined || range === null || lo === null || lo === undefined
      ? null
      : Math.min(100, Math.max(0, ((v - lo) / range) * 100));

  return (
    <div className="rounded-xl border border-border bg-card p-3">
      <div className="mb-2 flex items-center justify-between">
        <h3 className="text-sm font-semibold text-foreground">Analyst Price Targets</h3>
        <span className="font-mono text-xs text-muted-foreground">{symbol}</span>
      </div>
      {!loaded && <p className="py-2 text-sm text-muted-foreground">Loading price targets…</p>}
      {loaded && !hasTargets && (
        <p className="py-2 text-sm text-muted-foreground">Price targets unavailable</p>
      )}
      {loaded && hasTargets && (
        <div>
          {/* Range bar: low → high, with current-price and mean-target markers. */}
          <div className="relative mt-6 mb-1 h-2 rounded-full bg-secondary">
            {range !== null && (
              <>
                <span
                  className="absolute top-1/2 h-4 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-foreground"
                  style={{ left: `${pct(price) ?? 0}%` }}
                  title={`Current price ${fmt(price ?? null)}`}
                />
                <span
                  className="absolute top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-background bg-primary"
                  style={{ left: `${pct(mean) ?? 0}%` }}
                  title={`Mean target ${fmt(mean ?? null)}`}
                />
              </>
            )}
          </div>
          <div className="flex justify-between text-xs text-muted-foreground">
            <span>
              Low <span className="font-mono text-foreground">{fmt(lo ?? null)}</span>
            </span>
            <span>
              Mean <span className="font-mono text-foreground">{fmt(mean ?? null)}</span>
            </span>
            <span>
              High <span className="font-mono text-foreground">{fmt(hi ?? null)}</span>
            </span>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span>
              Current price <span className="font-mono text-foreground">{fmt(price)}</span>
            </span>
            {targets?.median !== null && targets?.median !== undefined && (
              <span>
                Median <span className="font-mono text-foreground">{fmt(targets.median)}</span>
              </span>
            )}
            {mean !== null && mean !== undefined && price !== null && (
              <span>
                {mean >= price ? "Upside" : "Downside"}{" "}
                <span className={mean >= price ? "text-green-500" : "text-red-500"}>
                  {(((mean - price) / price) * 100).toFixed(1)}%
                </span>
              </span>
            )}
          </div>
          <div className="mt-2 flex items-center gap-3 text-[14.3px] text-muted-foreground">
            <span className="flex items-center gap-1">
              <span className="inline-block h-3 w-1 rounded-full bg-foreground" /> current price
            </span>
            <span className="flex items-center gap-1">
              <span className="inline-block h-3 w-3 rounded-full bg-primary" /> mean target
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
