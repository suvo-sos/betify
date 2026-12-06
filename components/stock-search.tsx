"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown01Icon, Bookmark01Icon, BookmarkAdd01Icon, PlusSignIcon, Search01Icon, Tick01Icon } from "@hugeicons/core-free-icons";
import { STOCKS, marketFlag, type Market, type Stock } from "@/lib/stocks";
import { useSavedStocks } from "@/lib/saved-stocks";
import { cn } from "@/lib/utils";
import { HugeIcon } from "./huge-icon";
import { StockLogo } from "./stock-logo";

type MarketFilter = "All" | Market;

const MARKETS: MarketFilter[] = ["All", "New York", "Hong Kong", "China", "India"];

const POPULAR = ["AAPL", "NVDA", "TSLA", "0700.HK", "9988.HK", "600519.SS", "300750.SZ", "RELIANCE.NS"];

type SearchResponse = { results?: Stock[] };

export function StockSearch({ onAdd }: { onAdd: (stock: Stock) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [market, setMarket] = useState<MarketFilter>("All");
  const [menuOpen, setMenuOpen] = useState(false);
  // Live server results (Yahoo search via /api/search). Null = not fetched yet.
  const [serverResults, setServerResults] = useState<Stock[] | null>(null);
  const [searching, setSearching] = useState(false);
  // null = unknown yet, true = last server search worked, false = it failed
  // (client then shows the local list and says so).
  const [liveOk, setLiveOk] = useState<boolean | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const cacheRef = useRef(new Map<string, Stock[]>());
  const [saved, saveStock, unsaveStock] = useSavedStocks();
  const seqRef = useRef(0);
  // Tap detector: on touch, a tap's click can be swallowed (e.g. after a
  // scroll gesture in the list), so a still tap adds the stock on pointerup.
  // addStock dedupes by symbol, so pointerup + click both firing adds once.
  const tapRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((v) => !v);
      }
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (open) setTimeout(() => inputRef.current?.focus(), 0);
  }, [open ]);

  // Instant local matches — shown immediately while the live search runs.
  const localResults = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = STOCKS.filter((s) => market === "All" || s.market === market);
    if (!q) {
      return POPULAR.map((sym) => STOCKS.find((s) => s.symbol === sym)!).filter(Boolean);
    }
    return list.filter(
      (s) =>
        s.symbol.toLowerCase().includes(q) ||
        s.name.toLowerCase().includes(q) ||
        s.market.toLowerCase().includes(q),
    );
  }, [query, market]);

  // Live Yahoo search, debounced 200ms, with a client-side cache so repeat
  // queries return in a few ms. Local results stay visible while it loads.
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
      setLiveOk(true);
      return;
    }
    setSearching(true);
    setLiveOk(null);
    const seq = ++seqRef.current;
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(q)}&limit=20`, {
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
      } catch (e) {
        if (ctrl.signal.aborted || seqRef.current !== seq) return;
        // Yahoo search unavailable (blocked / rate-limited): keep the local
        // list and say so honestly instead of inventing tickers.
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

  // Merged results: live Yahoo results first, then any local matches Yahoo
  // did not return, deduped by symbol, then the Market filter applies.
  const results = useMemo(() => {
    const q = query.trim();
    if (!q) return localResults;
    const seen = new Set<string>();
    const merged: Stock[] = [];
    for (const s of [...(serverResults ?? []), ...localResults]) {
      if (seen.has(s.symbol)) continue;
      seen.add(s.symbol);
      if (market !== "All" && s.market !== market && s.market !== "Other") continue;
      if (market !== "All" && s.market === "Other") continue;
      merged.push(s);
    }
    return merged;
  }, [query, market, serverResults, localResults]);

  const add = (s: Stock) => {
    onAdd(s);
    setOpen(false);
    setQuery("");
    setServerResults(null);
  };

  if (!open) {
    return (
      <button
        type="button"
        aria-label="Open search"
        onClick={() => setOpen(true)}
        className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-border bg-card text-foreground shadow-sm transition-colors hover:bg-secondary"
      >
        <HugeIcon icon={PlusSignIcon} size={18} />
      </button>
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center px-4 pt-[12vh]" role="dialog" aria-modal="true" aria-label="Search stocks">
      <button aria-label="Close search" className="absolute inset-0 bg-black/40" onClick={() => setOpen(false)} />
      <div className="relative w-full max-w-lg overflow-hidden rounded-lg border border-border bg-card text-card-foreground shadow-xl">
        <div className="flex items-center gap-2 border-b border-border px-3 py-2.5">
          <HugeIcon icon={Search01Icon} size={18} className="shrink-0 text-muted-foreground" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search stocks, tickers, companies, or indices across all markets…"
            className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground/45"
          />
          <div className="relative shrink-0">
            <button
              type="button"
              onClick={() => setMenuOpen((v) => !v)}
              aria-haspopup="listbox"
              aria-expanded={menuOpen}
              className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs font-medium"
            >
              {market === "All" ? "Market: All" : `Market: ${marketFlag(market)}`}
              <HugeIcon icon={ArrowDown01Icon} size={14} className={cn("transition-transform", menuOpen && "rotate-180")} />
            </button>
            {menuOpen && (
              <ul role="listbox" className="absolute right-0 top-full z-10 mt-1 w-44 overflow-hidden rounded-md border border-border bg-card shadow-lg">
                {MARKETS.map((m) => (
                  <li key={m}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={market === m}
                      onClick={() => { setMarket(m); setMenuOpen(false); }}
                      className="flex w-full items-center justify-between px-3 py-2 text-left text-xs hover:bg-secondary"
                    >
                      <span className="inline-flex items-center gap-2">
                        <span>{m === "All" ? "🌐" : marketFlag(m)}</span>
                        <span>{m === "All" ? "All exchanges" : m}</span>
                      </span>
                      {market === m && <HugeIcon icon={Tick01Icon} size={14} className="text-accent" />}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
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
            <li className="px-4 py-6 text-center text-sm text-muted-foreground">No stocks match “{query}”.</li>
          )}
          {results.length === 0 && searching && (
            <li className="px-4 py-6 text-center text-sm text-muted-foreground">Searching Yahoo Finance…</li>
          )}
          {results.map((s) => {
            const isSaved = saved.some((x) => x.symbol === s.symbol);
            return (
            <li key={s.symbol} className="flex items-center gap-0.5 px-1">
              <button
                type="button"
                onClick={() => add(s)}
                onPointerDown={(e) => { tapRef.current = { x: e.clientX, y: e.clientY }; }}
                onPointerUp={(e) => {
                  const start = tapRef.current;
                  tapRef.current = null;
                  if (start && Math.abs(e.clientX - start.x) < 10 && Math.abs(e.clientY - start.y) < 10) {
                    add(s);
                  }
                }}
                className="flex min-w-0 flex-1 touch-manipulation items-center gap-3 px-2 py-2 text-left hover:bg-secondary"
              >
                <StockLogo symbol={s.symbol} name={s.name} domain={s.domain} size={32} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{s.name}</span>
                  <span className="block text-xs text-muted-foreground">{s.symbol}</span>
                </span>
                <span className="rounded border border-border px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">{s.exchange}</span>
                <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border text-muted-foreground">
                  <HugeIcon icon={PlusSignIcon} size={14} />
                </span>
              </button>
              <button
                type="button"
                aria-label={isSaved ? `Remove ${s.symbol} from saved` : `Save ${s.symbol}`}
                title={isSaved ? "Saved" : "Save stock"}
                onClick={(e) => {
                  e.stopPropagation();
                  if (isSaved) unsaveStock(s.symbol);
                  else saveStock(s);
                }}
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground"
              >
                <HugeIcon icon={isSaved ? Bookmark01Icon : BookmarkAdd01Icon} size={16} className={isSaved ? "text-primary" : undefined} />
              </button>
            </li>
            );
          })}
        </ul>
        <p className="border-t border-border px-3 py-2 text-[11px] text-muted-foreground">
          {query.trim()
            ? liveOk === false
              ? "Yahoo search unavailable — showing local list only"
              : `Live Yahoo Finance search · thousands of stocks · ${marketFlag("New York")} ${marketFlag("Hong Kong")} ${marketFlag("China")} ${marketFlag("India")}`
            : "Popular stocks · type to search thousands via Yahoo Finance"}
        </p>
      </div>
    </div>
  );
}
