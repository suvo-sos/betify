import { NextResponse } from "next/server";
import { getDb } from "@/lib/d1";

/**
 * GET /api/payouts?user=<address> — the bettor's winnings, computed by
 * the scheduled agent-cron Worker after each market's verdict.
 * Payout formula: payout_usdc = shares (each winning token is worth
 * 1 mUSDC). Only markets with a YES/NO verdict have payout rows;
 * losing-side bettors have no row (they won 0) and cancelled markets
 * have none either. Joins prediction_markets for the question.
 * Returns { payouts: [{ marketId, question, side, shares, payoutUsdc,
 * claimed }] }, unclaimed first, newest first.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const user = (url.searchParams.get("user") || "").trim();
  if (!user) {
    return NextResponse.json({ ok: false, error: "Missing user" }, { status: 400 });
  }
  const db = getDb();
  if (!db) {
    return NextResponse.json({ ok: false, error: "DB unavailable" }, { status: 503 });
  }
  try {
    const res = await db
      .prepare(
        `SELECT p.market_id AS marketId, m.question AS question,
                p.side AS side, p.shares AS shares,
                p.payout_usdc AS payoutUsdc, p.claimed AS claimed
         FROM prediction_payouts p
         JOIN prediction_markets m ON m.market_id = p.market_id
         WHERE p.user = ? AND m.verdict IN ('yes', 'no')
         ORDER BY p.claimed ASC, p.created_at DESC`,
      )
      .bind(user)
      .all<{
        marketId: string;
        question: string;
        side: string;
        shares: number;
        payoutUsdc: number;
        claimed: number;
      }>();
    const payouts = (res.results ?? []).map((row) => ({
      marketId: row.marketId,
      question: row.question,
      side: row.side,
      shares: row.shares,
      payoutUsdc: row.payoutUsdc,
      claimed: row.claimed === 1,
    }));
    return NextResponse.json({ payouts });
  } catch (err) {
    console.error("payouts fetch failed", err);
    return NextResponse.json({ ok: false, error: "Fetch failed" }, { status: 500 });
  }
}
