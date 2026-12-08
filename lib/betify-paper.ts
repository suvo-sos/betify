"use client";

/**
 * Betify paper ledger — the FALLBACK while devnet SOL is
 * unavailable (faucet capped), so the demo still works. On-chain is
 * the default: Predictions place real devnet swaps when the test
 * wallet has SOL for fees. One paper book, per-device
 * in localStorage:
 *
 *  - Prediction trades: paper mUSDC (starts at 1,000, the same amount
 *    the burner faucet hands out). A trade buys YES/NO outcome tokens
 *    at the market's live pm-AMM price; a winning resolved trade can
 *    be claimed for 1 mUSDC per token, and a cancelled trade refunds
 *    the stake (the tokens are worthless when there is no winner).
 *
 * Nothing here touches the chain. On-chain trades live in the
 * Predictions view (burner wallet) and are shown alongside these in
 * the Positions view.
 */

import { useCallback, useEffect, useState } from "react";
import type { LiveMarket } from "@/lib/pm-amm";

const CHANGED_EVENT = "betify-paper-changed";

export const PAPER_USDC_START = 1000;

export interface PaperPredictionTrade {
  id: string;
  /** Market PDA (base58) — for joining back to live/resolved markets. */
  pda: string;
  name: string;
  side: "yes" | "no";
  /** mUSDC paid in. */
  amountUsdc: number;
  /** Outcome tokens received (human units, e.g. 1.9281 YES). */
  tokens: number;
  /** Market YES price % at entry (0–100). */
  entryPricePct: number;
  createdAt: number;
  /** "belief" only exists on rows saved before the Belief feature was
   *  removed; nothing writes it any more. */
  source: "belief" | "manual";
  claimed?: boolean;
}

const PREDICTIONS_KEY = "betify-paper-predictions";
const PAPER_USDC_KEY = "betify-paper-usdc";

function newId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function dispatchChanged() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(CHANGED_EVENT));
  }
}

function readJson<T>(key: string, fallback: T): T {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage errors
  }
  dispatchChanged();
}

// ---- prediction trades ---------------------------------------------

export function loadPaperPredictions(): PaperPredictionTrade[] {
  const list = readJson<unknown[]>(PREDICTIONS_KEY, []);
  if (!Array.isArray(list)) return [];
  return list.filter(
    (t): t is PaperPredictionTrade =>
      typeof t === "object" &&
      t !== null &&
      typeof (t as PaperPredictionTrade).id === "string" &&
      typeof (t as PaperPredictionTrade).pda === "string" &&
      ((t as PaperPredictionTrade).side === "yes" || (t as PaperPredictionTrade).side === "no") &&
      typeof (t as PaperPredictionTrade).amountUsdc === "number" &&
      typeof (t as PaperPredictionTrade).tokens === "number",
  );
}

export function loadPaperUsdc(): number {
  const v = readJson<unknown>(PAPER_USDC_KEY, PAPER_USDC_START);
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : PAPER_USDC_START;
}

/** Record a paper prediction trade. Throws when the paper balance is too low. */
export function placePaperPredictionTrade(trade: Omit<PaperPredictionTrade, "id" | "createdAt" | "claimed">): PaperPredictionTrade {
  const balance = loadPaperUsdc();
  if (trade.amountUsdc > balance) {
    throw new Error(
      `Not enough paper mUSDC. Need ${trade.amountUsdc}, have ${balance.toFixed(2)}.`,
    );
  }
  const full: PaperPredictionTrade = {
    ...trade,
    id: newId(),
    createdAt: Date.now(),
  };
  writeJson(PREDICTIONS_KEY, [full, ...loadPaperPredictions()]);
  writeJson(PAPER_USDC_KEY, balance - trade.amountUsdc);
  return full;
}

/** Claim a winning resolved paper trade: 1 mUSDC per winning token. */
export function claimPaperPredictionTrade(id: string): number {
  const trades = loadPaperPredictions();
  const trade = trades.find((t) => t.id === id);
  if (!trade) throw new Error("Trade not found.");
  if (trade.claimed) throw new Error("Already claimed.");
  const winnings = trade.tokens;
  writeJson(
    PREDICTIONS_KEY,
    trades.map((t) => (t.id === id ? { ...t, claimed: true } : t)),
  );
  writeJson(PAPER_USDC_KEY, loadPaperUsdc() + winnings);
  return winnings;
}

/**
 * Refund a cancelled paper trade: the STAKE comes back, not the tokens.
 * A cancelled market has no winner, so the tokens are worthless —
 * crediting tokens would pay 0 and silently eat the stake, and the
 * trade would sit in Positions as a full loss even though the market
 * was suspended. Marks the trade claimed so it can never refund twice.
 */
export function refundPaperPredictionTrade(id: string): number {
  const trades = loadPaperPredictions();
  const trade = trades.find((t) => t.id === id);
  if (!trade) throw new Error("Trade not found.");
  if (trade.claimed) throw new Error("Already claimed.");
  const refund = trade.amountUsdc;
  writeJson(
    PREDICTIONS_KEY,
    trades.map((t) => (t.id === id ? { ...t, claimed: true } : t)),
  );
  writeJson(PAPER_USDC_KEY, loadPaperUsdc() + refund);
  return refund;
}

/** Current value of a paper prediction trade, from the live/resolved market. */
export function paperTradeValue(
  trade: PaperPredictionTrade,
  byPda: Map<string, LiveMarket>,
  dbVerdicts?: Map<string, "yes" | "no" | "cancel">,
): { value: number | null; won: boolean; resolved: boolean; cancelled: boolean; stale: boolean } {
  const market = byPda.get(trade.pda);
  if (market?.account.resolved) {
    const won =
      (market.account.winningSide === 1 && trade.side === "yes") ||
      (market.account.winningSide === 2 && trade.side === "no");
    return { value: won && !trade.claimed ? trade.tokens : 0, won, resolved: true, cancelled: false, stale: false };
  }
  // The agent's D1 verdict settles paper too: the market may be
  // decided in D1 (cron or browser resolver) long before anyone
  // settles it on-chain — or never settled on-chain at all when the
  // creator is offline / out of SOL. Without this, a paper winner's
  // trade sat as "Market no longer listed" forever and could never
  // be claimed, even though the agent had already declared the win.
  const verdict = dbVerdicts?.get(trade.pda);
  if (verdict) {
    if (verdict === "cancel") {
      // Cancelled = refund the stake: the tokens are worthless with
      // no winner, so valuing this at 0 would show a full loss and
      // leave the money stuck with no way to get it back.
      return { value: trade.amountUsdc, won: false, resolved: true, cancelled: true, stale: false };
    }
    const won = verdict === trade.side;
    return { value: won && !trade.claimed ? trade.tokens : 0, won, resolved: true, cancelled: false, stale: false };
  }
  if (!market) {
    // The live list is capped at the 50 soonest-ending markets, so a
    // live trade's market can be missing even while it is still
    // tradeable. Value it from the STORED entry price instead of
    // returning null: a live position must never read as worthless
    // ("value —", total PnL −stake) just because its market fell out
    // of the list. `stale` tells the UI this is the entry-price value,
    // not a live quote.
    const entrySidePrice =
      trade.side === "yes" ? trade.entryPricePct / 100 : 1 - trade.entryPricePct / 100;
    return {
      value: trade.tokens * entrySidePrice,
      won: false,
      resolved: false,
      cancelled: false,
      stale: true,
    };
  }
  const price = trade.side === "yes" ? market.state.price : 1 - market.state.price;
  return { value: trade.tokens * price, won: false, resolved: false, cancelled: false, stale: false };
}

// ---- hook ------------------------------------------------------------

export interface BetifyPaperState {
  predTrades: PaperPredictionTrade[];
  paperUsdc: number;
  refresh: () => void;
}

export function useBetifyPaper(): BetifyPaperState {
  const [predTrades, setPredTrades] = useState<PaperPredictionTrade[]>([]);
  const [paperUsdc, setPaperUsdc] = useState<number>(PAPER_USDC_START);

  const refresh = useCallback(() => {
    setPredTrades(loadPaperPredictions());
    setPaperUsdc(loadPaperUsdc());
  }, []);

  useEffect(() => {
    refresh();
    window.addEventListener(CHANGED_EVENT, refresh);
    return () => window.removeEventListener(CHANGED_EVENT, refresh);
  }, [refresh]);

  return { predTrades, paperUsdc, refresh };
}
