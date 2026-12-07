import { NextResponse } from "next/server";
import { getDb } from "@/lib/d1";

/**
 * POST /api/bets { marketId, user, side, amountUsdc, shares, txSig } —
 * records a bet in D1 (table prediction_bets) after an on-chain swap
 * succeeds. marketId is the market PDA (base58), user is the burner
 * wallet address, side is "yes" | "no", amountUsdc is the mUSDC spent
 * (human units), shares is the tokens received (human units, from the
 * quote's minOutput). Returns { ok: true }. Fire-and-forget from the
 * client: a failed write must never block the trade.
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
  try {
    await db
      .prepare(
        `INSERT INTO prediction_bets
           (market_id, user, side, amount_usdc, shares, tx_sig, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(marketId, user, side, amountUsdc, shares, txSig, Date.now())
      .run();
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("bet record failed", err);
    return NextResponse.json({ ok: false, error: "Record failed" }, { status: 500 });
  }
}
