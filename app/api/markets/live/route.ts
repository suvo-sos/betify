import { NextResponse } from "next/server";
import { getDb } from "@/lib/d1";

interface LiveRow {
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
 * GET /api/markets/live?limit=50 — markets Betify itself created and
 * opened on-chain (status='live', source='created' in D1), soonest-
 * ending first (default 50, max 50). Only source='created' rows count:
 * the 'seen' rows are devnet markets the app merely observed, and
 * there are thousands of those — they would crowd out our own markets
 * the same way the on-chain top-50 does. The Live tab pins these at
 * the top of its list so they are never crowded out by the thousands
 * of short-term devnet markets that the on-chain discovery returns.
 * Returns { markets: [{ marketId, question, creator, createdAt,
 * startTime, expiresAt, resolutionCriteria, resolutionSource,
 * imageUrl, category, volumeUsdc }] }.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const limitRaw = parseInt(url.searchParams.get("limit") || "50", 10);
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 50) : 50;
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
         WHERE m.status = 'live' AND m.source = 'created' AND m.resolved = 0 AND m.expires_at > ?
         ORDER BY m.expires_at ASC
         LIMIT ?`,
      )
      .bind(Date.now(), limit)
      .all<LiveRow>();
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
      volumeUsdc: r.volume_usdc ?? 0,
    }));
    return NextResponse.json({ markets });
  } catch (e) {
    console.error("GET /api/markets/live failed", e);
    return NextResponse.json({ ok: false, error: "failed" }, { status: 500 });
  }
}
