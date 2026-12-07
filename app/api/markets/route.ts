import { NextResponse } from "next/server";
import { getDb } from "@/lib/d1";

/**
 * POST /api/markets { marketId, question, creator, durationSecs } —
 * records a market created on-chain in D1 (table prediction_markets).
 * marketId is the on-chain market PDA (base58) — the key every on-chain
 * call needs. expires_at is computed server-side from durationSecs.
 * INSERT OR IGNORE: a re-post of the same market is a no-op. Returns
 * { ok: true }. Fire-and-forget from the client: a failed write must
 * never block the create flow.
 */
export async function POST(req: Request) {
  let body: {
    marketId?: string;
    question?: string;
    creator?: string;
    durationSecs?: number;
  } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    body = {};
  }
  const marketId = (body.marketId || "").trim();
  const question = (body.question || "").trim();
  const creator = (body.creator || "").trim();
  const durationSecs = body.durationSecs;
  if (!marketId || !question || !creator || !Number.isFinite(durationSecs) || (durationSecs as number) <= 0) {
    return NextResponse.json({ ok: false, error: "Missing marketId, question, creator or durationSecs" }, { status: 400 });
  }
  const now = Date.now();
  const expiresAt = now + (durationSecs as number) * 1000;
  const db = getDb();
  if (!db) {
    return NextResponse.json({ ok: false, error: "DB unavailable" }, { status: 503 });
  }
  try {
    await db
      .prepare(
        `INSERT OR IGNORE INTO prediction_markets
           (market_id, question, creator, created_at, expires_at, resolved)
         VALUES (?, ?, ?, ?, ?, 0)`,
      )
      .bind(marketId, question, creator, now, expiresAt)
      .run();
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("market record failed", err);
    return NextResponse.json({ ok: false, error: "Record failed" }, { status: 500 });
  }
}

/**
 * PATCH /api/markets { marketId, verdict } — marks a market resolved in
 * D1 once the Resolver has settled it (or cancelled it). verdict is
 * "yes" | "no" | "cancel". Returns { ok: true }.
 */
export async function PATCH(req: Request) {
  let body: { marketId?: string; verdict?: string } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    body = {};
  }
  const marketId = (body.marketId || "").trim();
  const verdict = (body.verdict || "").trim();
  if (!marketId || (verdict !== "yes" && verdict !== "no" && verdict !== "cancel")) {
    return NextResponse.json({ ok: false, error: "Missing marketId or invalid verdict" }, { status: 400 });
  }
  const db = getDb();
  if (!db) {
    return NextResponse.json({ ok: false, error: "DB unavailable" }, { status: 503 });
  }
  try {
    await db
      .prepare(
        `UPDATE prediction_markets
         SET resolved = 1, verdict = ?, resolved_at = ?
         WHERE market_id = ?`,
      )
      .bind(verdict, Date.now(), marketId)
      .run();
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("market resolve record failed", err);
    return NextResponse.json({ ok: false, error: "Record failed" }, { status: 500 });
  }
}
