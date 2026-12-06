"use client";

/**
 * Tiger Trade paper ledger — the FALLBACK while devnet SOL is
 * unavailable (faucet capped), so the demo still works. On-chain is
 * the default: Belief and Predictions place real devnet swaps when
 * the test wallet has SOL for fees. Two paper books, both per-device
 * in localStorage:
 *
 *  - Prediction trades: paper mUSDC (starts at 1,000, the same amount
 *    the burner faucet hands out). A trade buys YES/NO outcome tokens
 *    at the market's live pm-AMM price; a winning resolved trade can
 *    be claimed for 1 mUSDC per token.
 *  - Perp positions: paper USD (starts at $10,000). Margin is locked
 *    on open, returned + P&L on close, lost on liquidation.
 *
 * Nothing here touches the chain. On-chain trades live in the
 * Predictions view (burner wallet) and are shown alongside these in
 * the Positions view.
 */

import { useCallback, useEffect, useState } from "react";

const CHANGED_EVENT = "tiger-paper-changed";

export const PAPER_USDC_START = 1000;
export const PERP_USD_START = 10000;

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

export interface PerpPosition {
  id: string;
  symbol: string; // SOL | BTC | ETH
  name: string;
  side: "long" | "short";
  leverage: number;
  /** Notional size in USD. */
  sizeUsd: number;
  /** Margin locked in USD (= size / leverage). */
  marginUsd: number;
  entryPrice: number;
  openedAt: number;
  status: "open" | "closed" | "liquidated";
  closePrice?: number;
  closePnlUsd?: number;
  closeReason?: string;
}

const PREDICTIONS_KEY = "tiger-trade-paper-predictions";
const PAPER_USDC_KEY = "tiger-trade-paper-usdc";
const PERP_POSITIONS_KEY = "tiger-trade-perp-positions";
const PERP_BALANCE_KEY = "tiger-trade-perp-balance";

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

// ---- perps -----------------------------------------------------------

export function loadPerpPositions(): PerpPosition[] {
  const list = readJson<unknown[]>(PERP_POSITIONS_KEY, []);
  if (!Array.isArray(list)) return [];
  return list.filter(
    (p): p is PerpPosition =>
      typeof p === "object" &&
      p !== null &&
      typeof (p as PerpPosition).id === "string" &&
      typeof (p as PerpPosition).symbol === "string" &&
      ((p as PerpPosition).side === "long" || (p as PerpPosition).side === "short") &&
      typeof (p as PerpPosition).sizeUsd === "number" &&
      typeof (p as PerpPosition).marginUsd === "number" &&
      typeof (p as PerpPosition).entryPrice === "number",
  );
}

export function loadPerpBalance(): number {
  const v = readJson<unknown>(PERP_BALANCE_KEY, PERP_USD_START);
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : PERP_USD_START;
}

/** Open a perp position. Locks the margin from the paper balance. Throws when too low. */
export function openPerpPosition(pos: Omit<PerpPosition, "id" | "openedAt" | "status">): PerpPosition {
  const balance = loadPerpBalance();
  if (pos.marginUsd > balance) {
    throw new Error(
      `Not enough paper balance. Margin needed $${pos.marginUsd.toFixed(2)}, have $${balance.toFixed(2)}.`,
    );
  }
  const full: PerpPosition = { ...pos, id: newId(), openedAt: Date.now(), status: "open" };
  writeJson(PERP_POSITIONS_KEY, [full, ...loadPerpPositions()]);
  writeJson(PERP_BALANCE_KEY, balance - pos.marginUsd);
  return full;
}

function updatePerpPosition(id: string, patch: Partial<PerpPosition>) {
  writeJson(
    PERP_POSITIONS_KEY,
    loadPerpPositions().map((p) => (p.id === id ? { ...p, ...patch } : p)),
  );
}

/** Close at the mark price: margin back + P&L (can be negative). */
export function closePerpPosition(id: string, markPrice: number): PerpPosition {
  const pos = loadPerpPositions().find((p) => p.id === id);
  if (!pos) throw new Error("Position not found.");
  if (pos.status !== "open") throw new Error("Position is already closed.");
  const pnl = perpPnlUsd(pos, markPrice);
  updatePerpPosition(id, {
    status: "closed",
    closePrice: markPrice,
    closePnlUsd: pnl,
    closeReason: "Closed by user",
  });
  writeJson(PERP_BALANCE_KEY, loadPerpBalance() + pos.marginUsd + pnl);
  return { ...pos, status: "closed", closePrice: markPrice, closePnlUsd: pnl, closeReason: "Closed by user" };
}

/** Liquidate: the whole margin is lost. */
export function liquidatePerpPosition(id: string, markPrice: number): PerpPosition {
  const pos = loadPerpPositions().find((p) => p.id === id);
  if (!pos) throw new Error("Position not found.");
  if (pos.status !== "open") return pos;
  updatePerpPosition(id, {
    status: "liquidated",
    closePrice: markPrice,
    closePnlUsd: -pos.marginUsd,
    closeReason: "Liquidated",
  });
  // Margin was already deducted at open and is NOT returned.
  return { ...pos, status: "liquidated", closePrice: markPrice, closePnlUsd: -pos.marginUsd, closeReason: "Liquidated" };
}

// ---- math (pure, shared by the Perps + Positions views) -------------

/** Simplified liquidation price (no maintenance margin): long loses 1/leverage. */
export function perpLiqPrice(side: "long" | "short", entry: number, leverage: number): number {
  return side === "long" ? entry * (1 - 1 / leverage) : entry * (1 + 1 / leverage);
}

/** Unrealised P&L in USD at the mark price (notional * return). */
export function perpPnlUsd(pos: Pick<PerpPosition, "side" | "sizeUsd" | "entryPrice">, mark: number): number {
  const ret =
    pos.side === "long"
      ? (mark - pos.entryPrice) / pos.entryPrice
      : (pos.entryPrice - mark) / pos.entryPrice;
  return ret * pos.sizeUsd;
}

export function isLiquidated(pos: PerpPosition, mark: number): boolean {
  if (pos.status !== "open") return false;
  const liq = perpLiqPrice(pos.side, pos.entryPrice, pos.leverage);
  return pos.side === "long" ? mark <= liq : mark >= liq;
}

// ---- hook ------------------------------------------------------------

export interface TigerPaperState {
  predTrades: PaperPredictionTrade[];
  paperUsdc: number;
  perpPositions: PerpPosition[];
  perpBalance: number;
  refresh: () => void;
}

export function useTigerPaper(): TigerPaperState {
  const [predTrades, setPredTrades] = useState<PaperPredictionTrade[]>([]);
  const [paperUsdc, setPaperUsdc] = useState<number>(PAPER_USDC_START);
  const [perpPositions, setPerpPositions] = useState<PerpPosition[]>([]);
  const [perpBalance, setPerpBalance] = useState<number>(PERP_USD_START);

  const refresh = useCallback(() => {
    setPredTrades(loadPaperPredictions());
    setPaperUsdc(loadPaperUsdc());
    setPerpPositions(loadPerpPositions());
    setPerpBalance(loadPerpBalance());
  }, []);

  useEffect(() => {
    refresh();
    window.addEventListener(CHANGED_EVENT, refresh);
    return () => window.removeEventListener(CHANGED_EVENT, refresh);
  }, [refresh]);

  return { predTrades, paperUsdc, perpPositions, perpBalance, refresh };
}
