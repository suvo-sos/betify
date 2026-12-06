"use client";

/**
 * Betify paper ledger — the FALLBACK while devnet SOL is
 * unavailable (faucet capped), so the demo still works. On-chain is
 * the default: Belief and Predictions place real devnet swaps when
 * the test wallet has SOL for fees. One paper book, per-device
 * in localStorage:
 *
 *  - Prediction trades: paper mUSDC (starts at 1,000, the same amount
 *    the burner faucet hands out). A trade buys YES/NO outcome tokens
 *    at the market's live pm-AMM price; a winning resolved trade can
 *    be claimed for 1 mUSDC per token.
 *
 * Nothing here touches the chain. On-chain trades live in the
 * Predictions view (burner wallet) and are shown alongside these in
 * the Positions view.
 */

import { useCallback, useEffect, useState } from "react";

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
