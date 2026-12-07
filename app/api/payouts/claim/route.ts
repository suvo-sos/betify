import { NextResponse } from "next/server";
import { getDb } from "@/lib/d1";

/**
 * POST /api/payouts/claim { marketId, user } — marks a bettor's payout
 * for a market as claimed after they call send.claimWinnings on-chain.
 * Called by the app right after the claim transaction succeeds, so the
 * payout is never shown as unclaimed again. Returns { ok: true }.
 */
export async function POST(req: Request) {
  let body: { marketId?: string; user?: string } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    body = {};
  }
  const marketId = (body.marketId || "").trim();
  const user = (body.user || "").trim();
  if (!marketId || !user) {
    return NextResponse.json({ ok: false, error: "Missing marketId or user" }, { status: 400 });
  }
  const db = getDb();
  if (!db) {
    return NextResponse.json({ ok: false, error: "DB unavailable" }, { status: 503 });
  }
  try {
    await db
      .prepare(
        `UPDATE prediction_payouts
         SET claimed = 1, claimed_at = ?
         WHERE market_id = ? AND user = ?`,
      )
      .bind(Date.now(), marketId, user)
      .run();
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("payout claim mark failed", err);
    return NextResponse.json({ ok: false, error: "Update failed" }, { status: 500 });
  }
}
