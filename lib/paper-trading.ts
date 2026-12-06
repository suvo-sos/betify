"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

// Paper trading account: virtual rupees, real live prices. Cash,
// holdings and trades now live in Cloudflare D1 behind /api/db/*
// (GET/POST/DELETE /api/db/paper, GET /api/db/trades). localStorage
// (`stock-paper-account`) is only a fallback when the database is
// unavailable (e.g. local `next dev` without the D1 binding) and a
// one-time import source: on first successful API contact, existing
// local data is imported once if the DB is empty, then the local key
// is cleared and the DB is the source of truth from then on. The
// fallback never writes into the DB and never overwrites DB data.
// Non-INR stocks are converted to rupees at the live {currency}INR
// Yahoo rate via /api/stats.

export const PAPER_STARTING_CASH_INR = 100000;

const KEY = "stock-paper-account";
const CHANGED_EVENT = "paper-account-changed";
const IMPORT_MARKER_KEY = "stock-db-imported-v1";
const IMPORT_DOMAIN = "paper";

export type PaperHolding = { qty: number; avgPriceInr: number };
export type PaperTrade = {
  id: string;
  symbol: string;
  side: "buy" | "sell";
  qty: number;
  priceInr: number;
  totalInr: number;
  time: number;
};
export type PaperAccount = { cashInr: number; holdings: Record<string, PaperHolding>; trades: PaperTrade[]; totalDepositedInr?: number };

function newTradeId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function emptyAccount(): PaperAccount {
  return { cashInr: PAPER_STARTING_CASH_INR, holdings: {}, trades: [], totalDepositedInr: PAPER_STARTING_CASH_INR };
}

function dispatchChanged() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(CHANGED_EVENT));
  }
}

// ---------- one-time import marker ----------
// Shared marker key across the three D1-backed stores; each domain
// records its own flag inside the stored JSON object, so the import
// decision is made once per domain and never repeated.
function importDecided(): boolean {
  try {
    const raw = localStorage.getItem(IMPORT_MARKER_KEY);
    if (!raw) return false;
    return (JSON.parse(raw) as Record<string, unknown>)[IMPORT_DOMAIN] === true;
  } catch {
    return false;
  }
}

function markImportDecided(): void {
  try {
    let marker: Record<string, boolean> = {};
    try {
      marker = JSON.parse(localStorage.getItem(IMPORT_MARKER_KEY) ?? "{}") as Record<string, boolean>;
    } catch {
      marker = {};
    }
    marker[IMPORT_DOMAIN] = true;
    localStorage.setItem(IMPORT_MARKER_KEY, JSON.stringify(marker));
  } catch {
    // ignore storage errors
  }
}

// ---------- localStorage (fallback + import source) ----------

function readLocalAccount(): PaperAccount {
  if (typeof window === "undefined") return emptyAccount();
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return emptyAccount();
    const parsed = JSON.parse(raw) as Partial<PaperAccount>;
    const cash =
      typeof parsed.cashInr === "number" && Number.isFinite(parsed.cashInr)
        ? parsed.cashInr
        : PAPER_STARTING_CASH_INR;
    const holdings: Record<string, PaperHolding> = {};
    const h = (parsed.holdings ?? {}) as Record<string, unknown>;
    for (const [sym, v] of Object.entries(h)) {
      const qty = (v as PaperHolding)?.qty;
      const avg = (v as PaperHolding)?.avgPriceInr;
      if (typeof qty === "number" && qty > 0 && typeof avg === "number" && avg > 0) {
        holdings[sym.toUpperCase()] = { qty, avgPriceInr: avg };
      }
    }
    // Old stored accounts predate the trades log and the deposited
    // total; both default (trades [], deposited = starting cash).
    const trades: PaperTrade[] = Array.isArray(parsed.trades)
      ? (parsed.trades as unknown[]).filter(
          (t): t is PaperTrade => {
            const tr = t as Partial<PaperTrade>;
            return (
              typeof tr?.id === "string" &&
              typeof tr?.symbol === "string" &&
              (tr?.side === "buy" || tr?.side === "sell") &&
              typeof tr?.qty === "number" &&
              typeof tr?.priceInr === "number" &&
              typeof tr?.totalInr === "number" &&
              typeof tr?.time === "number"
            );
          },
        )
      : [];
    const totalDepositedInr =
      typeof parsed.totalDepositedInr === "number" &&
      Number.isFinite(parsed.totalDepositedInr) &&
      parsed.totalDepositedInr > 0
        ? parsed.totalDepositedInr
        : PAPER_STARTING_CASH_INR;
    return { cashInr: cash, holdings, trades, totalDepositedInr };
  } catch {
    return emptyAccount();
  }
}

function saveLocalAccount(a: PaperAccount) {
  try {
    localStorage.setItem(KEY, JSON.stringify(a));
  } catch {
    // ignore
  }
  dispatchChanged();
}

// ---------- D1 mapping helpers ----------

function parseTime(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const t = Date.parse(value);
    if (Number.isFinite(t)) return t;
  }
  return Date.now();
}

function mapHoldings(value: unknown): Record<string, PaperHolding> {
  const holdings: Record<string, PaperHolding> = {};
  if (!Array.isArray(value)) return holdings;
  for (const entry of value) {
    const h = entry as Partial<{ symbol: unknown; qty: unknown; avgPriceInr: unknown }>;
    if (
      typeof h?.symbol === "string" &&
      typeof h?.qty === "number" &&
      h.qty > 0 &&
      typeof h?.avgPriceInr === "number" &&
      h.avgPriceInr > 0
    ) {
      holdings[h.symbol.toUpperCase()] = { qty: h.qty, avgPriceInr: h.avgPriceInr };
    }
  }
  return holdings;
}

function mapTrade(value: unknown): PaperTrade | null {
  const t = value as Partial<PaperTrade> & { createdAt?: unknown };
  if (
    t == null ||
    typeof t !== "object" ||
    (typeof t.id !== "string" && typeof t.id !== "number") ||
    typeof t.symbol !== "string" ||
    (t.side !== "buy" && t.side !== "sell") ||
    typeof t.qty !== "number" ||
    typeof t.priceInr !== "number" ||
    typeof t.totalInr !== "number"
  ) {
    return null;
  }
  return {
    id: String(t.id),
    symbol: t.symbol,
    side: t.side,
    qty: t.qty,
    priceInr: t.priceInr,
    totalInr: t.totalInr,
    time: parseTime(t.time ?? t.createdAt),
  };
}

function mapTrades(value: unknown): PaperTrade[] {
  if (!Array.isArray(value)) return [];
  const trades: PaperTrade[] = [];
  for (const entry of value) {
    const t = mapTrade(entry);
    if (t) trades.push(t);
  }
  return trades;
}

// ---------- D1 sync ----------

// In-memory cache: the sync getters (loadAccount) must stay
// synchronous for existing callers, so they read this cache once it
// is populated, and the localStorage snapshot before that.
let cache: PaperAccount | null = null;
// null = not yet probed, true = DB is the source of truth,
// false = DB unavailable, localStorage behaviour.
let dbMode: boolean | null = null;
let syncPromise: Promise<boolean> | null = null;

async function fetchAccountFromDb(): Promise<PaperAccount> {
  const [paperRes, tradesRes] = await Promise.all([fetch("/api/db/paper"), fetch("/api/db/trades")]);
  if (!paperRes.ok) throw new Error(`Paper account unavailable (${paperRes.status})`);
  if (!tradesRes.ok) throw new Error(`Trades unavailable (${tradesRes.status})`);
  const paper = (await paperRes.json().catch(() => null)) as {
    cashInr?: unknown;
    holdings?: unknown;
    totalDepositedInr?: unknown;
  } | null;
  const tradesJson = (await tradesRes.json().catch(() => null)) as { trades?: unknown } | null;
  return {
    cashInr:
      typeof paper?.cashInr === "number" && Number.isFinite(paper.cashInr)
        ? paper.cashInr
        : PAPER_STARTING_CASH_INR,
    holdings: mapHoldings(paper?.holdings),
    trades: mapTrades(tradesJson?.trades),
    totalDepositedInr:
      typeof paper?.totalDepositedInr === "number" &&
      Number.isFinite(paper.totalDepositedInr) &&
      paper.totalDepositedInr > 0
        ? paper.totalDepositedInr
        : PAPER_STARTING_CASH_INR,
  };
}

// One-time import: if the DB account is still the fresh default and
// localStorage holds real data, POST it to /api/db/import. Returns
// true when the import endpoint answered OK (caller re-fetches so the
// cache holds the authoritative DB state). The local key is cleared
// only when the server confirms it imported the paper section; if
// the DB already has data, the DB wins and localStorage is ignored.
async function maybeImportPaper(dbAccount: PaperAccount): Promise<boolean> {
  if (typeof window === "undefined" || importDecided()) return false;
  const dbEmpty =
    dbAccount.cashInr === PAPER_STARTING_CASH_INR &&
    Object.keys(dbAccount.holdings).length === 0 &&
    dbAccount.trades.length === 0;
  if (!dbEmpty) {
    markImportDecided();
    return false;
  }
  let local: PaperAccount;
  try {
    if (localStorage.getItem(KEY) == null) {
      markImportDecided();
      return false;
    }
    local = readLocalAccount();
  } catch {
    markImportDecided();
    return false;
  }
  const hasData =
    Object.keys(local.holdings).length > 0 ||
    local.trades.length > 0 ||
    local.cashInr !== PAPER_STARTING_CASH_INR ||
    (local.totalDepositedInr ?? PAPER_STARTING_CASH_INR) !== PAPER_STARTING_CASH_INR;
  if (!hasData) {
    try {
      localStorage.removeItem(KEY);
    } catch {
      // ignore
    }
    markImportDecided();
    return false;
  }
  try {
    const res = await fetch("/api/db/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        paper: {
          cashInr: local.cashInr,
          totalDepositedInr: local.totalDepositedInr ?? PAPER_STARTING_CASH_INR,
          holdings: Object.entries(local.holdings).map(([symbol, h]) => ({
            symbol,
            qty: h.qty,
            avgPriceInr: h.avgPriceInr,
          })),
          trades: local.trades.map((t) => ({
            symbol: t.symbol,
            side: t.side,
            qty: t.qty,
            priceInr: t.priceInr,
            totalInr: t.totalInr,
            createdAt: new Date(t.time).toISOString(),
          })),
        },
      }),
    });
    if (!res.ok) return false;
    const data = (await res.json().catch(() => null)) as { imported?: { paper?: unknown } } | null;
    if (data?.imported?.paper) {
      try {
        localStorage.removeItem(KEY);
      } catch {
        // ignore
      }
    }
    markImportDecided();
    return true;
  } catch {
    // Import not attempted/confirmed: no marker, so a later load
    // retries. Local data is untouched.
    return false;
  }
}

// Probe the DB once per session. On success the cache holds DB data
// (after any one-time import); on any failure (503 "database
// unavailable", network error, ...) the app falls back to
// localStorage behaviour for the rest of the session.
function ensureDb(): Promise<boolean> {
  if (dbMode !== null) return Promise.resolve(dbMode);
  if (syncPromise) return syncPromise;
  syncPromise = (async () => {
    try {
      let account = await fetchAccountFromDb();
      const imported = await maybeImportPaper(account);
      if (imported) account = await fetchAccountFromDb();
      cache = account;
      dbMode = true;
      dispatchChanged();
      return true;
    } catch {
      dbMode = false;
      cache = readLocalAccount();
      return false;
    }
  })();
  return syncPromise;
}

export function loadAccount(): PaperAccount {
  return cache ?? readLocalAccount();
}

export function formatInr(n: number): string {
  return `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2, minimumFractionDigits: n < 100 ? 2 : 0 })}`;
}

export function formatInrCompact(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 100000) return `₹${(n / 100000).toFixed(2)}L`;
  if (abs >= 1000) return `₹${(n / 1000).toFixed(1)}k`;
  return formatInr(n);
}

type StatsQuote = { price?: number; currency?: string };

async function fetchStats(symbol: string): Promise<StatsQuote> {
  const res = await fetch(`/api/stats?symbol=${encodeURIComponent(symbol)}`);
  const data = (await res.json().catch(() => null)) as (StatsQuote & { error?: string }) | null;
  if (!res.ok) throw new Error(data?.error || `Quote unavailable (${res.status})`);
  if (typeof data?.price !== "number" || !Number.isFinite(data.price) || data.price <= 0) {
    throw new Error("Quote unavailable");
  }
  return data;
}

// Live price of a symbol, converted to rupees.
export async function getPriceInr(symbol: string): Promise<{ priceInr: number; price: number; currency: string }> {
  const q = await fetchStats(symbol);
  const currency = (q.currency || "USD").toUpperCase();
  if (currency === "INR") return { priceInr: q.price as number, price: q.price as number, currency };
  const fx = await fetchStats(`${currency}INR=X`);
  if (typeof fx.price !== "number" || !Number.isFinite(fx.price) || fx.price <= 0) {
    throw new Error("Rupee conversion rate unavailable");
  }
  return { priceInr: (q.price as number) * fx.price, price: q.price as number, currency };
}

type DbTradeResponse = {
  cashInr?: unknown;
  holdings?: unknown;
  trade?: unknown;
  totalDepositedInr?: unknown;
  error?: unknown;
};

// POST a trade to D1. Returns the updated account, or throws the
// server's error (e.g. not enough cash / not enough held qty). A 503
// after the DB was reachable is a hard error, not a silent fallback:
// localStorage may already have been cleared by the import, so
// trading against a default local account would be wrong.
async function postTradeToDb(
  symbol: string,
  side: "buy" | "sell",
  qty: number,
  priceInr: number,
  currency: string,
): Promise<{ account: PaperAccount; trade: PaperTrade | null }> {
  const res = await fetch("/api/db/paper", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ symbol, side, qty, priceInr, currency }),
  });
  const data = (await res.json().catch(() => null)) as DbTradeResponse | null;
  if (res.status === 503) throw new Error("Paper trading database unavailable. Try again shortly.");
  if (!res.ok) {
    throw new Error(
      typeof data?.error === "string" && data.error ? data.error : `Trade failed (${res.status})`,
    );
  }
  const trade = mapTrade(data?.trade);
  const account: PaperAccount = {
    cashInr:
      typeof data?.cashInr === "number" && Number.isFinite(data?.cashInr)
        ? data.cashInr
        : (cache?.cashInr ?? PAPER_STARTING_CASH_INR),
    holdings: mapHoldings(data?.holdings),
    trades: cache?.trades ?? [],
    totalDepositedInr:
      typeof data?.totalDepositedInr === "number" &&
      Number.isFinite(data.totalDepositedInr)
        ? data.totalDepositedInr
        : (cache?.totalDepositedInr ?? PAPER_STARTING_CASH_INR),
  };
  if (trade) {
    const seen = new Set<string>();
    account.trades = [trade, ...account.trades].filter((t) => {
      if (seen.has(t.id)) return false;
      seen.add(t.id);
      return true;
    });
  }
  return { account, trade };
}



function roundQty(qty: number): number {
  return Math.round(qty * 1e6) / 1e6;
}

export async function buyPaper(
  symbol: string,
  value: number,
  opts?: { by?: "shares" | "amount" },
): Promise<{ costInr: number; priceInr: number; qty: number }> {
  const sym = symbol.trim().toUpperCase();
  if (!sym) throw new Error("Enter a symbol");
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(opts?.by === "amount" ? "Amount must be more than 0" : "Quantity must be more than 0");
  }
  const { priceInr, currency } = await getPriceInr(sym);
  const qty = opts?.by === "amount" ? roundQty(value / priceInr) : value;
  if (!Number.isFinite(qty) || qty <= 0) throw new Error("Quantity must be more than 0");
  if (await ensureDb()) {
    const { account, trade } = await postTradeToDb(sym, "buy", qty, priceInr, currency);
    cache = account;
    dispatchChanged();
    return { costInr: trade?.totalInr ?? priceInr * qty, priceInr, qty };
  }
  // Fallback: localStorage account, same math as before.
  const cost = priceInr * qty;
  const account = readLocalAccount();
  if (cost > account.cashInr) {
    throw new Error(`Not enough cash. Need ${formatInr(cost)}, have ${formatInr(account.cashInr)}.`);
  }
  const prev = account.holdings[sym];
  const nextQty = (prev?.qty ?? 0) + qty;
  const nextAvg = prev ? (prev.avgPriceInr * prev.qty + cost) / nextQty : priceInr;
  const trades = account.trades ?? [];
  saveLocalAccount({
    cashInr: account.cashInr - cost,
    holdings: { ...account.holdings, [sym]: { qty: nextQty, avgPriceInr: nextAvg } },
    totalDepositedInr: account.totalDepositedInr ?? PAPER_STARTING_CASH_INR,
    trades: [
      ...trades,
      { id: newTradeId(), symbol: sym, side: "buy", qty, priceInr, totalInr: cost, time: Date.now() },
    ],
  });
  return { costInr: cost, priceInr, qty };
}

export async function sellPaper(
  symbol: string,
  value: number,
  opts?: { by?: "shares" | "amount" },
): Promise<{ proceedsInr: number; priceInr: number; qty: number }> {
  const sym = symbol.trim().toUpperCase();
  if (!sym) throw new Error("Enter a symbol");
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(opts?.by === "amount" ? "Amount must be more than 0" : "Quantity must be more than 0");
  }
  const { priceInr, currency } = await getPriceInr(sym);
  let qty = opts?.by === "amount" ? roundQty(value / priceInr) : value;
  if (!Number.isFinite(qty) || qty <= 0) throw new Error("Quantity must be more than 0");
  if (await ensureDb()) {
    const { account, trade } = await postTradeToDb(sym, "sell", qty, priceInr, currency);
    cache = account;
    dispatchChanged();
    return { proceedsInr: trade?.totalInr ?? priceInr * qty, priceInr, qty };
  }
  // Fallback: localStorage account, same math as before.
  const account = readLocalAccount();
  const prev = account.holdings[sym];
  if (!prev || prev.qty < qty) throw new Error(`You hold ${prev?.qty ?? 0} ${sym}.`);
  const proceeds = priceInr * qty;
  const holdings = { ...account.holdings };
  const left = roundQty(prev.qty - qty);
  if (left <= 0) delete holdings[sym];
  else holdings[sym] = { qty: left, avgPriceInr: prev.avgPriceInr };
  const trades = account.trades ?? [];
  saveLocalAccount({
    cashInr: account.cashInr + proceeds,
    holdings,
    totalDepositedInr: account.totalDepositedInr ?? PAPER_STARTING_CASH_INR,
    trades: [
      ...trades,
      { id: newTradeId(), symbol: sym, side: "sell", qty, priceInr, totalInr: proceeds, time: Date.now() },
    ],
  });
  return { proceedsInr: proceeds, priceInr, qty };
}

export function usePaperAccount() {
  const [account, setAccount] = useState<PaperAccount>(emptyAccount());
  const [prices, setPrices] = useState<Record<string, number>>({});
  const [pricesLoading, setPricesLoading] = useState(false);

  useEffect(() => {
    setAccount(loadAccount());
    const onChange = () => setAccount(loadAccount());
    window.addEventListener(CHANGED_EVENT, onChange);
    // Pull the D1 account in the background; the changed event fired
    // by ensureDb() (or this .then) refreshes the state. Until then
    // the UI shows the localStorage snapshot, as before.
    let cancelled = false;
    void ensureDb().then(() => {
      if (!cancelled) setAccount(loadAccount());
    });
    return () => {
      cancelled = true;
      window.removeEventListener(CHANGED_EVENT, onChange);
    };
  }, []);

  const refreshPrices = useCallback(async (symbols: string[]) => {
    if (symbols.length === 0) {
      setPrices({});
      return;
    }
    setPricesLoading(true);
    try {
      const entries = await Promise.all(
        symbols.map(async (s) => {
          try {
            const p = await getPriceInr(s);
            return [s, p.priceInr] as const;
          } catch {
            return [s, null] as const;
          }
        }),
      );
      const next: Record<string, number> = {};
      for (const [s, p] of entries) if (p != null) next[s] = p;
      setPrices(next);
    } finally {
      setPricesLoading(false);
    }
  }, []);

  const holdingSymbols = useMemo(() => Object.keys(account.holdings), [account.holdings]);

  useEffect(() => {
    void refreshPrices(holdingSymbols);
  }, [holdingSymbols, refreshPrices]);

  const investedInr = holdingSymbols.reduce(
    (sum, s) => sum + (prices[s] ?? 0) * account.holdings[s].qty,
    0,
  );
  const costBasis = holdingSymbols.reduce(
    (sum, s) => sum + account.holdings[s].avgPriceInr * account.holdings[s].qty,
    0,
  );
  const totalInr = account.cashInr + investedInr;
  const pnlInr = investedInr - costBasis;
  // Total return against everything ever deposited (starting cash +
  // later deposits), from real live prices and real D1 holdings.
  const totalDepositedInr =
    account.totalDepositedInr ?? PAPER_STARTING_CASH_INR;
  const pnlPct =
    totalDepositedInr > 0
      ? ((totalInr - totalDepositedInr) / totalDepositedInr) * 100
      : 0;

  return {
    account,
    prices,
    pricesLoading,
    investedInr,
    totalInr,
    pnlInr,
    totalDepositedInr,
    pnlPct,
    refreshPrices: () => void refreshPrices(holdingSymbols),
  };
}
