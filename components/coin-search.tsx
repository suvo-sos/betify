"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { PlusSignIcon, Search01Icon } from "@hugeicons/core-free-icons";
import { COINS, displaySymbol, type AddedCoin } from "@/lib/coins";
import { HugeIcon } from "./huge-icon";

type YahooResult = {
  symbol: string;
  name: string;
};

/**
 * Coin-only search for the Home Page header. Lists coins (the built-in
 * list + live Yahoo crypto search), never stocks. Picking one calls
 * onAdd with an AddedCoin so it lands on the Home Page coin list.
 */
export function CoinSearch({
  onAdd,
  trigger,
}: {
  onAdd: (coin: AddedCoin) => void;
  /** The search-bar trigger shown in the header. Clicking it opens the dialog. */
  trigger?: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [serverResults, setServerResults] = useState<YahooResult[] | null>(null);
  const [searching, setSearching] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const cacheRef = useRef(new Map<string, YahooResult[]>());

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (open) setTimeout(() => inputRef.current?.focus(), 0);
  }, [open ]);

  // Built-in coins, filtered by the query.
  const localResults = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return COINS;
    return COINS.filter(
      (c) =>
        c.symbol.toLowerCase().includes(q) ||
        c.name.toLowerCase().includes(q)
    );
  }, [query]);

  // Live Yahoo search for crypto (symbols ending in -USD), debounced.
  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setServerResults(null);
      setSearching(false);
      return;
    }
    const cached = cacheRef.current.get(q.toLowerCase());
    if (cached) {
      setServerResults(cached);
      setSearching(false);
      return;
    }
    setSearching(true);
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
        const data = (await res.json()) as {
          results?: Array<{ symbol?: string; name?: string }>;
        };
        const coins = (data.results ?? [])
          .filter((r) => typeof r.symbol === "string" && r.symbol.endsWith("-USD"))
          .map((r) => ({
            symbol: r.symbol as string,
            name: (r.name as string) || (r.symbol as string),
          }));
        cacheRef.current.set(q.toLowerCase(), coins);
        setServerResults(coins);
      } catch {
        setServerResults([]);
      } finally {
        setSearching(false);
      }
    }, 200);
    return () => clearTimeout(t);
  }, [query]);

  // Merge: live crypto results first, then built-in coins, deduped by symbol.
  const results = useMemo(() => {
    const seen = new Set<string>();
    const merged: Array<{ symbol: string; name: string; yahooSymbol: string }> = [];
    for (const s of serverResults ?? []) {
      if (seen.has(s.symbol)) continue;
      seen.add(s.symbol);
      merged.push({
        symbol: displaySymbol(s.symbol),
        name: s.name,
        yahooSymbol: s.symbol,
      });
    }
    for (const c of localResults) {
      if (seen.has(c.yahooSymbol)) continue;
      seen.add(c.yahooSymbol);
      merged.push({
        symbol: c.symbol,
        name: c.name,
        yahooSymbol: c.yahooSymbol,
      });
    }
    return merged;
  }, [serverResults, localResults]);

  const add = (coin: AddedCoin) => {
    onAdd(coin);
    setOpen(false);
    setQuery("");
    setServerResults(null);
  };

  if (!open) {
    if (trigger) {
      return (
        <span onClick={() => setOpen(true)} className="contents cursor-pointer">
          {trigger}
        </span>
      );
    }
    return (
      <button
        type="button"
        aria-label="Open coin search"
        onClick={() => setOpen(true)}
        className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-border bg-card text-foreground shadow-sm transition-colors hover:bg-secondary"
      >
        <HugeIcon icon={PlusSignIcon} size={18} />
      </button>
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center px-4 pt-[12vh]" role="dialog" aria-modal="true" aria-label="Search coins">
      <button aria-label="Close search" className="absolute inset-0 bg-black/40" onClick={() => setOpen(false)} />
      <div className="relative w-full max-w-lg overflow-hidden rounded-lg border border-border bg-card text-card-foreground shadow-xl">
        <div className="flex items-center gap-2 border-b border-border px-3 py-2.5">
          <HugeIcon icon={Search01Icon} size={18} className="shrink-0 text-muted-foreground" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search coins…"
            className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground/45"
          />
          <kbd className="hidden shrink-0 rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground sm:inline-block">ESC</kbd>
        </div>
        <div className="flex items-center gap-2 border-b border-border px-3 py-1.5">
          <span className="text-xs text-muted-foreground">
            {searching ? "Searching…" : `${results.length} result${results.length === 1 ? "" : "s"}`}
          </span>
          {searching && <span className="text-xs text-muted-foreground">· live</span>}
        </div>
        <ul className="max-h-[50vh] overflow-y-auto py-1">
          {results.length === 0 && !searching && (
            <li className="px-4 py-6 text-center text-sm text-muted-foreground">No coins match “{query}”.</li>
          )}
          {results.length === 0 && searching && (
            <li className="px-4 py-6 text-center text-sm text-muted-foreground">Searching Yahoo Finance…</li>
          )}
          {results.map((c) => (
            <li key={c.yahooSymbol}>
              <button
                type="button"
                onClick={() => add(c)}
                className="flex min-w-0 w-full touch-manipulation items-center gap-3 px-4 py-2 text-left hover:bg-secondary"
              >
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-bold text-primary">
                  {c.symbol.slice(0, 2)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{c.name}</span>
                  <span className="block text-xs text-muted-foreground">{c.symbol}/USD</span>
                </span>
                <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border text-muted-foreground">
                  <HugeIcon icon={PlusSignIcon} size={14} />
                </span>
              </button>
            </li>
          ))}
        </ul>
        <p className="border-t border-border px-3 py-2 text-[11px] text-muted-foreground">
          Coins only · live Yahoo Finance crypto search
        </p>
      </div>
    </div>
  );
}
