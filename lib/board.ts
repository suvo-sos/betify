"use client";

import { useCallback, useMemo } from "react";
import { useSyncedValue } from "@/lib/app-state";

/**
 * Conviction board — the pinned prediction markets.
 *
 * One synced key ("betify-board-placed") holds both the pin list and
 * the card layout: a market is pinned iff it has a card, and the card
 * carries its x/y/z position. Synced via lib/app-state (localStorage
 * cache, D1 wins) — same mechanism as the rest of the app state.
 */
export const BOARD_PLACED_KEY = "betify-board-placed";

export interface BoardPlaced {
  /** Market PDA (base58) — also the card id. */
  pda: string;
  /** Market question, snapshotted at pin time for cards whose market is gone. */
  name: string;
  x: number;
  y: number;
  z: number;
}

export function parseBoardPlaced(raw: string | null): BoardPlaced[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (c): c is BoardPlaced =>
          typeof c === "object" &&
          c !== null &&
          typeof (c as BoardPlaced).pda === "string" &&
          typeof (c as BoardPlaced).name === "string" &&
          typeof (c as BoardPlaced).x === "number" &&
          typeof (c as BoardPlaced).y === "number" &&
          typeof (c as BoardPlaced).z === "number",
      )
      .map((c) => ({
        pda: c.pda,
        name: c.name,
        x: c.x,
        y: c.y,
        z: Number.isFinite(c.z) ? c.z : 10,
      }));
  } catch {
    return [];
  }
}

/** Grid slot for the next pinned card (phones stack in one column). */
export function nextBoardPosition(n: number, isTouch: boolean): { x: number; y: number } {
  return {
    x: isTouch ? 48 : 48 + (n % 4) * 320,
    y: isTouch ? 48 + n * 208 : 48 + Math.floor(n / 4) * 208,
  };
}

/** Toggle a market's pin: unpin if pinned, else pin it in the next grid slot. */
export function toggleBoardPin(
  placed: BoardPlaced[],
  market: { pda: string; name: string },
  isTouch: boolean,
): BoardPlaced[] {
  if (placed.some((p) => p.pda === market.pda)) {
    return placed.filter((p) => p.pda !== market.pda);
  }
  const pos = nextBoardPosition(placed.length, isTouch);
  const z = placed.reduce((max, p) => Math.max(max, p.z ?? 10), 10) + 1;
  return [...placed, { pda: market.pda, name: market.name, x: pos.x, y: pos.y, z }];
}

/** Synced board state: [placed cards, setter, ready]. */
export function useBoardPlaced(): [
  BoardPlaced[],
  (next: BoardPlaced[]) => void,
  boolean,
] {
  const [raw, setRaw, ready] = useSyncedValue(BOARD_PLACED_KEY);
  const placed = useMemo(() => parseBoardPlaced(raw), [raw]);
  const setPlaced = useCallback(
    (next: BoardPlaced[]) => setRaw(JSON.stringify(next)),
    [setRaw],
  );
  return [placed, setPlaced, ready];
}
