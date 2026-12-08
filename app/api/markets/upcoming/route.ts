import { NextResponse } from "next/server";
import { getDb } from "@/lib/d1";

interface UpcomingRow {
  market_id: string;
  question: string;
  creator: string;
  created_at: number;
  start_time: number | null;
  expires_at: number;
  resolution_criteria: string | null;
  resolution_source: string | null;
  image_url: string | null;
  category: string | null;
  volume_usdc: number | null;
}

/**
 * GET /api/markets/upcoming?limit=10 — markets the Verify agent
 * approved and listed as Upcoming (status='upcoming'), soonest
 * starting first (default 10, max 20). These are NOT on-chain yet and
 * NOT tradeable — they open when the creator taps "Open market" at or
 * after the start time. Returns { markets: [{ marketId, question,
 * creator, createdAt, startTime, expiresAt, resolutionCriteria,
 * resolutionSource }] }.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const limitRaw = parseInt(url.searchParams.get("limit") || "10", 10);
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 20) : 10;
  const db = getDb();
  if (!db) {
    return NextResponse.json({ ok: false, error: "DB unavailable" }, { status: 503 });
  }
  try {
    const res = await db
      .prepare(
        `SELECT m.market_id, m.question, m.creator, m.created_at, m.start_time,
                m.expires_at, m.resolution_criteria, m.resolution_source, m.image_url,
                m.category,
                COALESCE(s.total_volume_usdc, 0) AS volume_usdc
         FROM prediction_markets m
         LEFT JOIN prediction_market_stats s ON s.market_id = m.market_id
         WHERE m.status = 'upcoming' AND m.resolved = 0 AND m.expires_at > ?
         ORDER BY m.start_time ASC
         LIMIT ?`,
      )
      .bind(Date.now(), limit)
      .all<UpcomingRow>();
    const markets = (res.results ?? []).map((r) => ({
      marketId: r.market_id,
      question: r.question,
      creator: r.creator,
      createdAt: r.created_at,
      startTime: r.start_time,
      expiresAt: r.expires_at,
      resolutionCriteria: r.resolution_criteria,
      resolutionSource: r.resolution_source,
      imageUrl: r.image_url ?? null,
      category: r.category ?? null,
      // Real volume from the stats rollup (real bets only). 0 when
      // nobody has traded yet — shown as $0, never invented.
      volumeUsdc: r.volume_usdc ?? 0,
    }));
    return NextResponse.json({ markets });
  } catch (err) {
    console.error("upcoming lookup failed", err);
    return NextResponse.json({ ok: false, error: "Lookup failed" }, { status: 500 });
  }
}
