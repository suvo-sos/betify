"use client";

import { useCallback, useEffect, useState } from "react";
import {
  addAlert,
  loadAlerts,
  PRICE_ALERTS_CHANGED_EVENT,
  removeAlert,
  type Alert,
} from "@/lib/price-alerts";
import { cn } from "@/lib/utils";

export function PriceAlertsPanel({ symbol }: { symbol: string }) {
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [target, setTarget] = useState("");
  const [direction, setDirection] = useState<"above" | "below">("above");
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    setAlerts(loadAlerts());
  }, []);

  useEffect(() => {
    refresh();
    window.addEventListener(PRICE_ALERTS_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(PRICE_ALERTS_CHANGED_EVENT, refresh);
  }, [refresh]);

  const sym = symbol.trim().toUpperCase();
  const mine = alerts.filter((a) => a.symbol === sym);

  const onAdd = () => {
    const value = parseFloat(target);
    if (!Number.isFinite(value) || value <= 0) {
      setError("Enter a target price above 0.");
      return;
    }
    addAlert(sym, value, direction);
    setTarget("");
    setError(null);
  };

  return (
    <div className="rounded-xl border border-border bg-card p-3">
      <div className="flex items-center justify-between">
        <div className="text-sm font-semibold">Price Alerts</div>
        <span className="font-mono text-xs text-muted-foreground">{sym}</span>
      </div>

      <div className="mt-3 flex items-center gap-1.5">
        <input
          type="number"
          inputMode="decimal"
          min={0}
          step="any"
          value={target}
          onChange={(e) => { setTarget(e.target.value); setError(null); }}
          onKeyDown={(e) => { if (e.key === "Enter") onAdd(); }}
          placeholder="Target price"
          aria-label="Target price"
          className="min-w-0 flex-1 rounded-md border border-input bg-background px-2 py-1.5 text-xs outline-none focus:border-ring"
        />
        <select
          value={direction}
          onChange={(e) => setDirection(e.target.value as "above" | "below")}
          aria-label="Direction"
          className="shrink-0 rounded-md border border-input bg-background px-2 py-1.5 text-xs outline-none focus:border-ring"
        >
          <option value="above">Above</option>
          <option value="below">Below</option>
        </select>
        <button
          type="button"
          onClick={onAdd}
          className="shrink-0 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90"
        >
          Add
        </button>
      </div>
      {error && <div className="mt-1.5 text-[14.3px] text-red-600">{error}</div>}

      {mine.length === 0 ? (
        <div className="mt-3 text-xs text-muted-foreground">No alerts for {sym} yet.</div>
      ) : (
        <ul className="mt-2 space-y-1.5">
          {mine.map((a) => (
            <li key={a.id} className="flex items-center gap-2 rounded-lg border border-border/60 px-2 py-1.5 text-xs">
              <span className={cn("font-mono font-medium", a.triggered ? "text-muted-foreground line-through" : "text-foreground")}>
                {a.direction === "above" ? "≥" : "≤"} {a.target.toLocaleString("en-US", { maximumFractionDigits: 4 })}
              </span>
              <span className="text-muted-foreground">
                {new Date(a.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
              </span>
              {a.triggered && (
                <span className="rounded-full bg-secondary px-1.5 py-0.5 text-[13px] font-medium text-muted-foreground">Triggered</span>
              )}
              <button
                type="button"
                onClick={() => removeAlert(a.id)}
                aria-label={`Delete alert ${a.direction} ${a.target}`}
                className="ml-auto inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground"
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="mt-3 text-[14.3px] leading-relaxed text-muted-foreground">
        Alerts fire while this app is open.
      </div>
    </div>
  );
}
