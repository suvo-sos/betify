"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  CalculatorIcon,
  Cancel01Icon,
  ChartLineIcon,
  News01Icon,
  PlusSignIcon,
  Search01Icon,
  TerminalIcon,
} from "@hugeicons/core-free-icons";
import type { IconSvgElement } from "@hugeicons/react";
import { STOCKS, type Stock } from "@/lib/stocks";
import { cn } from "@/lib/utils";
import { HugeIcon } from "./huge-icon";
import { StockLogo } from "./stock-logo";

export type CommandActionType = "chart" | "terminal" | "news" | "financials" | "add";

export type CommandAction = { type: CommandActionType; symbol: string; name?: string };

const ACTIONS: { type: CommandActionType; label: string; icon: IconSvgElement }[] = [
  { type: "chart", label: "Open chart", icon: ChartLineIcon },
  { type: "terminal", label: "Open terminal", icon: TerminalIcon },
  { type: "news", label: "Open news", icon: News01Icon },
  { type: "financials", label: "Open financials", icon: CalculatorIcon },
  { type: "add", label: "Add to canvas", icon: PlusSignIcon },
];

const POPULAR = ["AAPL", "NVDA", "TSLA", "0700.HK", "9988.HK", "600519.SS", "300750.SZ", "RELIANCE.NS"];

type SearchResponse = { results?: Stock[] };

/**
 * Command palette (Ctrl+K). Searches the same /api/search endpoint as
 * StockSearch (live Yahoo, local 77-ticker list as instant fallback).
 * Picking a result shows five function choices for that stock; picking
 * one fires onAction and closes the palette. The coordinator owns the
 * Ctrl+K shortcut and the header button — this is only the palette.
 */
export function CommandBar({
  open,
  onClose,
  onAction,
}: {
  open: boolean;
  onClose: () => void;
  onAction: (a: CommandAction) => void;
}) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Stock | null>(null);
  const [serverResults, setServerResults] = useState<Stock[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [liveOk, setLiveOk] = useState<boolean | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const cacheRef = useRef(new Map<string, Stock[]>());
  const seqRef = useRef(0);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setSelected(null);
    setServerResults(null);
    setLiveOk(null);
    setTimeout(() => inputRef.current?.focus(), 0);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  // Instant local matches — shown immediately while the live search runs.
  const localResults = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return POPULAR.map((sym) => STOCKS.find((s) => s.symbol === sym)!).filter(Boolean);
    }
    return STOCKS.filter(
      (s) =>
        s.symbol.toLowerCase().includes(q) ||
        s.name.toLowerCase().includes(q) ||
        s.market.toLowerCase().includes(q),
    );
  }, [query]);

  // Live Yahoo search, debounced 200ms, client-side cache.
  useEffect(() => {
    const q = query.trim();
    setSelected(null);
    if (!q) {
      setServerResults(null);
      setSearching(false);
      return;
    }
    const cached = cacheRef.current.get(q.toLowerCase());
    if (cached) {
      setServerResults(cached);
      setSearching(false);
      setLiveOk(true);
      return;
    }
    setSearching(true);
    setLiveOk(null);
    const seq = ++seqRef.current;
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(q)}&limit=10`, {
          signal: ctrl.signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as SearchResponse;
        const list = Array.isArray(json.results) ? json.results : [];
        if (seqRef.current !== seq) return;
        cacheRef.current.set(q.toLowerCase(), list);
        if (cacheRef.current.size > 100) cacheRef.current.clear();
        setServerResults(list);
        setLiveOk(true);
      } catch {
        if (ctrl.signal.aborted || seqRef.current !== seq) return;
        // Yahoo search unavailable: keep the local list, say so honestly.
        setServerResults(null);
        setLiveOk(false);
      } finally {
        if (seqRef.current === seq) setSearching(false);
      }
    }, 200);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [query]);

  // Merged results: live Yahoo first, then local matches Yahoo missed.
  const results = useMemo(() => {
    const q = query.trim();
    if (!q) return localResults;
    const seen = new Set<string>();
    const merged: Stock[] = [];
    for (const s of [...(serverResults ?? []), ...localResults]) {
      if (seen.has(s.symbol)) continue;
      seen.add(s.symbol);
      merged.push(s);
    }
    return merged.slice(0, 10);
  }, [query, serverResults, localResults]);

  const pickFirst = () => {
    if (results.length > 0) setSelected(results[0]);
  };

  const fire = (type: CommandActionType) => {
    if (!selected) return;
    onAction({ type, symbol: selected.symbol, name: selected.name });
    onClose();
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center px-4 pt-[12vh]"
      role="dialog"
      aria-modal="true"
      aria-label="Command bar"
    >
      <button aria-label="Close command bar" className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative w-full max-w-lg overflow-hidden rounded-lg border border-border bg-card text-card-foreground shadow-xl">
        <div className="flex items-center gap-2 border-b border-border px-3 py-2.5">
          <HugeIcon icon={Search01Icon} size={18} className="shrink-0 text-muted-foreground" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                pickFirst();
              }
            }}
            placeholder="Type a command or search stocks…"
            className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground/45"
          />
          <kbd className="hidden shrink-0 rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground sm:inline-block">
            ESC
          </kbd>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary"
          >
            <HugeIcon icon={Cancel01Icon} size={16} />
          </button>
        </div>

        {selected ? (
          <div>
            <div className="flex items-center gap-3 border-b border-border bg-secondary/50 px-3 py-2.5">
              <StockLogo symbol={selected.symbol} name={selected.name} domain={selected.domain} size={32} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{selected.name}</span>
                <span className="block text-xs text-muted-foreground">
                  {selected.symbol} · {selected.exchange}
                </span>
              </span>
              <button
                type="button"
                onClick={() => setSelected(null)}
                className="shrink-0 rounded-md border border-border px-2 py-1 text-xs text-muted-foreground hover:bg-secondary"
              >
                Change
              </button>
            </div>
            <ul className="py-1">
              {ACTIONS.map((a) => (
                <li key={a.type}>
                  <button
                    type="button"
                    onClick={() => fire(a.type)}
                    className="flex w-full items-center gap-3 px-3 py-2.5 text-left text-sm hover:bg-secondary"
                  >
                    <HugeIcon icon={a.icon} size={16} className="shrink-0 text-muted-foreground" />
                    <span>{a.label}</span>
                    <span className="ml-auto text-xs text-muted-foreground">{selected.symbol}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <>
            <div className="flex items-center gap-2 border-b border-border px-3 py-1.5">
              <span className="text-xs text-muted-foreground">
                {searching ? "Searching…" : `${results.length} result${results.length === 1 ? "" : "s"}`}
              </span>
              {searching && <span className="text-xs text-muted-foreground">· live</span>}
              <span className="ml-auto text-xs text-muted-foreground">Enter picks the first result</span>
            </div>
            <ul className="max-h-[50vh] overflow-y-auto py-1">
              {results.length === 0 && !searching && (
                <li className="px-4 py-6 text-center text-sm text-muted-foreground">
                  No stocks match “{query}”.
                </li>
              )}
              {results.length === 0 && searching && (
                <li className="px-4 py-6 text-center text-sm text-muted-foreground">
                  Searching Yahoo Finance…
                </li>
              )}
              {results.map((s) => (
                <li key={s.symbol}>
                  <button
                    type="button"
                    onClick={() => setSelected(s)}
                    className={cn(
                      "flex w-full touch-manipulation items-center gap-3 px-3 py-2 text-left hover:bg-secondary",
                    )}
                  >
                    <StockLogo symbol={s.symbol} name={s.name} domain={s.domain} size={32} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{s.name}</span>
                      <span className="block text-xs text-muted-foreground">{s.symbol}</span>
                    </span>
                    <span className="rounded border border-border px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                      {s.exchange}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}

        <p className="border-t border-border px-3 py-2 text-[11px] text-muted-foreground">
          {query.trim()
            ? liveOk === false
              ? "Yahoo search unavailable — showing local list only"
              : "Live Yahoo Finance search · pick a stock, then choose what to do with it"
            : "Popular stocks · type to search thousands via Yahoo Finance"}
        </p>
      </div>
    </div>
  );
}
