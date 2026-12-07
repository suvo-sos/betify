import { NextResponse } from "next/server";
import { getDb } from "@/lib/d1";

/**
 * POST /api/bets { marketId, user, side, amountUsdc, shares, txSig } —
 * records a bet in D1 (table prediction_bets) after an on-chain swap
 * succeeds, and updates the room's stats rollup in
 * prediction_market_stats (bettor count, bet count, total volume,
 * per-side amounts/shares, first/last bet). marketId is the market PDA
 * (base58), user is the burner wallet address, side is "yes" | "no",
 * amountUsdc is the mUSDC spent (human units), shares is the tokens
 * received (human units, from the quote's expected output — the swap's
 * minOutput floor would understate the payout by ~1%). Returns
 * { ok: true }. Fire-and-forget from the client: a failed write must
 * never block the trade. The bet row is the source of truth — if the
 * stats upsert fails it is only logged and the bet still returns ok.
 */
export async function POST(req: Request) {
  let body: {
    marketId?: string;
    user?: string;
    side?: string;
    amountUsdc?: number;
    shares?: number;
    txSig?: string;
  } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    body = {};
  }
  const marketId = (body.marketId || "").trim();
  const user = (body.user || "").trim();
  const side = (body.side || "").trim().toLowerCase();
  const amountUsdc = body.amountUsdc;
  const shares = body.shares;
  const txSig = (body.txSig || "").trim() || null;
  if (
    !marketId ||
    !user ||
    (side !== "yes" && side !== "no") ||
    !Number.isFinite(amountUsdc) ||
    (amountUsdc as number) <= 0 ||
    !Number.isFinite(shares) ||
    (shares as number) <= 0
  ) {
    return NextResponse.json(
      { ok: false, error: "Missing marketId, user, side, amountUsdc or shares" },
      { status: 400 },
    );
  }
  const db = getDb();
  if (!db) {
    return NextResponse.json({ ok: false, error: "DB unavailable" }, { status: 503 });
  }
  const now = Date.now();
  try {
    await db
      .prepare(
        `INSERT INTO prediction_bets
           (market_id, user, side, amount_usdc, shares, tx_sig, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(marketId, user, side, amountUsdc, shares, txSig, now)
      .run();
  } catch (err) {
    console.error("bet record failed", err);
    return NextResponse.json({ ok: false, error: "Record failed" }, { status: 500 });
  }
  // Room stats rollup — derived from the bets, kept in one row so a
  // room's "how many people joined, how much volume" is a single read.
  // A failure here must never fail the bet itself (the bets table is
  // the source of truth; stats can always be rebuilt from it).
  try {
    const isYes = side === "yes";
    const yesAmount = isYes ? (amountUsdc as number) : 0;
    const noAmount = isYes ? 0 : (amountUsdc as number);
    const yesShares = isYes ? (shares as number) : 0;
    const noShares = isYes ? 0 : (shares as number);
    await db
      .prepare(
        `INSERT INTO prediction_market_stats
           (market_id, bettors, bet_count, total_volume_usdc,
            yes_amount_usdc, no_amount_usdc, yes_shares, no_shares,
            first_bet_at, last_bet_at, updated_at)
         VALUES (?, 0, 1, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(market_id) DO UPDATE SET
           bet_count = prediction_market_stats.bet_count + 1,
           total_volume_usdc = prediction_market_stats.total_volume_usdc + excluded.total_volume_usdc,
           yes_amount_usdc = prediction_market_stats.yes_amount_usdc + excluded.yes_amount_usdc,
           no_amount_usdc = prediction_market_stats.no_amount_usdc + excluded.no_amount_usdc,
           yes_shares = prediction_market_stats.yes_shares + excluded.yes_shares,
           no_shares = prediction_market_stats.no_shares + excluded.no_shares,
           first_bet_at = CASE WHEN prediction_market_stats.first_bet_at IS NULL
             THEN excluded.first_bet_at
             ELSE MIN(prediction_market_stats.first_bet_at, excluded.first_bet_at) END,
           last_bet_at = excluded.last_bet_at,
           updated_at = excluded.updated_at`,
      )
      .bind(
        marketId,
        amountUsdc,
        yesAmount,
        noAmount,
        yesShares,
        noShares,
        now,
        now,
        now,
      )
      .run();
    // Bettors = unique users who bet on this market. Counted in SQL
    // from the bets table every time, so it is always correct even if
    // a stats row was rebuilt or a bet arrived out of order.
    const countRes = await db
      .prepare(
        `SELECT COUNT(DISTINCT user) AS n FROM prediction_bets WHERE market_id = ?`,
      )
      .bind(marketId)
      .first<{ n: number }>("n");
    const bettors = typeof countRes === "number" ? countRes : (countRes?.n ?? 0);
    await db
      .prepare(
        `UPDATE prediction_market_stats SET bettors = ? WHERE market_id = ?`,
      )
      .bind(bettors, marketId)
      .run();
  } catch (err) {
    console.error("market stats update failed (bet itself was recorded)", err);
  }
  return NextResponse.json({ ok: true });
}
