"use client";

import { useCallback, useEffect, useState } from "react";
import { getSyncedValue, initSyncedState, setSyncedValue } from "./app-state";
import type { Stock } from "./stocks";

// Saved stocks: a bookmark list that syncs across devices (D1 via the
// shared app-state store). A saved stock keeps the fields the canvas,
// chart and news views need, so it can be added to the canvas or opened
// in news straight from the list.

export type SavedStock = {
  symbol: string;
  name: string;
  domain: string;
  exchange: string;
  market: string;
  currency: string;
  savedAt: number;
};

const KEY = "saved-stocks";
const MAX_SAVED = 100;

export function toSavedStock(stock: Stock): SavedStock {
  return {
    symbol: stock.symbol,
    name: stock.name,
    domain: stock.domain || "",
    exchange: stock.exchange || "",
    market: stock.market || "Other",
    currency: stock.currency || "USD",
    savedAt: Date.now(),
  };
}

export function toStock(saved: SavedStock): Stock {
  return {
    symbol: saved.symbol,
    name: saved.name,
    domain: saved.domain || "",
    exchange: saved.exchange || "",
    market: (saved.market as Stock["market"]) || "Other",
    currency: saved.currency || "USD",
  };
}

export function loadSavedStocks(): SavedStock[] {
  try {
    const raw = getSyncedValue(KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((s): s is SavedStock => !!s && typeof s === "object" && typeof (s as SavedStock).symbol === "string")
      .map((s) => ({
        symbol: s.symbol,
        name: typeof s.name === "string" ? s.name : s.symbol,
        domain: typeof s.domain === "string" ? s.domain : "",
        exchange: typeof s.exchange === "string" ? s.exchange : "",
        market: typeof s.market === "string" ? s.market : "Other",
        currency: typeof s.currency === "string" ? s.currency : "USD",
        savedAt: typeof s.savedAt === "number" ? s.savedAt : Date.now(),
      }))
      .slice(0, MAX_SAVED);
  } catch {
    return [];
  }
}

function persistSaved(list: SavedStock[]) {
  try {
    setSyncedValue(KEY, JSON.stringify(list.slice(0, MAX_SAVED)));
  } catch {
    // ignore
  }
}

export function isSaved(symbol: string): boolean {
  return loadSavedStocks().some((s) => s.symbol === symbol);
}

export function saveStock(stock: Stock): SavedStock[] {
  const list = loadSavedStocks();
  if (list.some((s) => s.symbol === stock.symbol)) return list;
  const next = [toSavedStock(stock), ...list];
  persistSaved(next);
  return next;
}

export function unsaveStock(symbol: string): SavedStock[] {
  const next = loadSavedStocks().filter((s) => s.symbol !== symbol);
  persistSaved(next);
  return next;
}

export function toggleSaved(stock: Stock): { saved: boolean; list: SavedStock[] } {
  if (isSaved(stock.symbol)) {
    return { saved: false, list: unsaveStock(stock.symbol) };
  }
  return { saved: true, list: saveStock(stock) };
}

// Save now (so the UI responds instantly), then resolve the company
// domain in the background when it's missing (Yahoo search results
// carry no domain, so their logos would otherwise never load). When a
// domain comes back, the saved entry is updated in place.
export function saveStockResolved(stock: Stock): SavedStock[] {
  const list = saveStock(stock);
  if (stock.domain) return list;
  void (async () => {
    try {
      const res = await fetch(
        `/api/stock-domain?symbol=${encodeURIComponent(stock.symbol)}&name=${encodeURIComponent(stock.name)}`,
        { signal: AbortSignal.timeout(10000) },
      );
      if (!res.ok) return;
      const data = (await res.json().catch(() => null)) as { domain?: string } | null;
      const domain = typeof data?.domain === "string" ? data.domain.trim().toLowerCase() : "";
      if (!domain) return;
      const next = loadSavedStocks().map((s) =>
        s.symbol === stock.symbol ? { ...s, domain } : s,
      );
      persistSaved(next);
    } catch {
      // ignore — the saved entry just keeps no logo
    }
  })();
  return list;
}

export function useSavedStocks(): [SavedStock[], (stock: Stock) => void, (symbol: string) => void] {
  const [saved, setSaved] = useState<SavedStock[]>([]);

  useEffect(() => {
    setSaved(loadSavedStocks());
    // D1 wins: re-read once the synced store has loaded.
    let cancelled = false;
    void initSyncedState().then(() => {
      if (!cancelled) setSaved(loadSavedStocks());
    });
    const onChange = (e: Event) => {
      const detail = (e as CustomEvent).detail as { key?: string } | undefined;
      if (!detail || detail.key === KEY || !detail.key) {
        setSaved(loadSavedStocks());
      }
    };
    window.addEventListener("app-state-changed", onChange);
    window.addEventListener("app-state-loaded", onChange);
    return () => {
      cancelled = true;
      window.removeEventListener("app-state-changed", onChange);
      window.removeEventListener("app-state-loaded", onChange);
    };
  }, []);

  const save = useCallback((stock: Stock) => {
    setSaved(saveStockResolved(stock));
  }, []);

  const unsave = useCallback((symbol: string) => {
    setSaved(unsaveStock(symbol));
  }, []);

  return [saved, save, unsave];
}
