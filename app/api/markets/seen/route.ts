import { NextResponse } from "next/server";
import { getDb } from "@/lib/d1";

/**
 * POST /api/markets/seen { markets: [{ marketId, question, expiresAt }] }
 * — records the live devnet markets the app is displaying in D1
 * (table prediction_markets, source 'seen', creator 'devnet'), so the
 * scheduled agent-cron can mark them ended on time for EVERY user.
 * Without this, only markets this app created are in D1, so a devnet
 * market anyone watches just vanishes when it expires instead of
 * showing up in "Recently ended".
 *
 * INSERT OR IGNORE: a market already recorded (seen or created) is a
 * no-op — a seen row is never downgraded, and a created row keeps its
 * real creator. Max 50 markets per call; extras are ignored.
 * Fire-and-forget from the client: always returns { ok: true } and
 * never throws, so a failed write can never block the market list.
 */
export async function POST(req: Request) {
  let body: {
    markets?: { marketId?: unknown; question?: unknown; expiresAt?: unknown }[];
  } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    body = {};
  }
  const list = Array.isArray(body.markets) ? body.markets.slice(0, 50) : [];
  const rows: { marketId: string; question: string; expiresAt: number }[] = [];
  for (const m of list) {
    const marketId = typeof m.marketId === "string" ? m.marketId.trim() : "";
    const question = typeof m.question === "string" ? m.question.trim().slice(0, 64) : "";
    const expiresAt = typeof m.expiresAt === "number" && Number.isFinite(m.expiresAt) ? m.expiresAt : 0;
    if (!marketId || !question || expiresAt <= 0) continue;
    rows.push({ marketId, question, expiresAt });
  }
  if (rows.length === 0) {
    return NextResponse.json({ ok: true });
  }
  const db = getDb();
  if (!db) {
    return NextResponse.json({ ok: true });
  }
  const now = Date.now();
  try {
    for (const r of rows) {
      await db
        .prepare(
          `INSERT OR IGNORE INTO prediction_markets
             (market_id, question, creator, created_at, expires_at, resolved, source)
           VALUES (?, ?, 'devnet', ?, ?, 0, 'seen')`,
        )
        .bind(r.marketId, r.question, now, r.expiresAt)
        .run();
    }
  } catch (err) {
    console.error("seen markets record failed", err);
  }
  return NextResponse.json({ ok: true });
}
