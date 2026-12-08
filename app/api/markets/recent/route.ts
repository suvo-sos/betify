import { NextResponse } from "next/server";
import { getDb } from "@/lib/d1";

interface RecentRow {
  market_id: string;
  question: string;
  creator: string;
  expires_at: number;
  resolved: number;
  verdict: string | null;
  resolved_at: number | null;
  run_trace: string | null;
  bettors: number | null;
  total_volume_usdc: number | null;
  image_url: string | null;
}

/**
 * GET /api/markets/recent?creator=<address>&limit=10 — markets this
 * creator made whose expires_at is in the past, most recent first
 * (default 10, max 20). Includes resolved ones with their verdict, so
 * the "Recently ended" section can show YES won / NO won / Cancelled
 * next to markets still waiting for the AI. runTrace is the saved
 * resolver run (JSON steps) when one was stored. Each row also carries
 * the room's stats from prediction_market_stats (bettors, total
 * volume) — 0 when nobody has bet yet.
 *
 * GET /api/markets/recent?scope=all&limit=10 — the SHARED list: ended
 * markets for ALL creators (including devnet 'seen' markets the app
 * recorded while displaying them), most recent first. This is what
 * every user sees in "Recently ended", so an ended prediction shows
 * up for everyone at the same time, live, without reloading.
 * Returns { markets: [{ marketId, question, creator, expiresAt,
 *   resolved, verdict, resolvedAt, runTrace, bettors,
 *   totalVolumeUsdc }] }.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const scopeAll = url.searchParams.get("scope") === "all";
  const creator = url.searchParams.get("creator")?.trim() || "";
  if (!scopeAll && !creator) {
    return NextResponse.json({ ok: false, error: "Missing creator" }, { status: 400 });
  }
  const limitRaw = parseInt(url.searchParams.get("limit") || "10", 10);
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 20) : 10;
  const db = getDb();
  if (!db) {
    return NextResponse.json({ ok: false, error: "DB unavailable" }, { status: 503 });
  }
  try {
    const res = scopeAll
      ? await db
          .prepare(
            `SELECT m.market_id, m.question, m.creator, m.expires_at,
                    m.resolved, m.verdict, m.resolved_at, m.run_trace,
                    m.image_url,
                    COALESCE(s.bettors, 0) AS bettors,
                    COALESCE(s.total_volume_usdc, 0) AS total_volume_usdc
             FROM prediction_markets m
             LEFT JOIN prediction_market_stats s ON s.market_id = m.market_id
             WHERE m.expires_at <= ? AND m.status IN ('live', 'upcoming')
             ORDER BY m.expires_at DESC
             LIMIT ?`,
          )
          .bind(Date.now(), limit)
          .all<RecentRow>()
      : await db
          .prepare(
            `SELECT m.market_id, m.question, m.creator, m.expires_at,
                    m.resolved, m.verdict, m.resolved_at, m.run_trace,
                    m.image_url,
                    COALESCE(s.bettors, 0) AS bettors,
                    COALESCE(s.total_volume_usdc, 0) AS total_volume_usdc
             FROM prediction_markets m
             LEFT JOIN prediction_market_stats s ON s.market_id = m.market_id
             WHERE m.creator = ? AND m.expires_at <= ? AND m.status IN ('live', 'upcoming')
             ORDER BY m.expires_at DESC
             LIMIT ?`,
          )
          .bind(creator, Date.now(), limit)
          .all<RecentRow>();
    const markets = (res.results ?? []).map((r) => ({
      marketId: r.market_id,
      question: r.question,
      creator: r.creator,
      expiresAt: r.expires_at,
      resolved: r.resolved === 1,
      verdict: r.verdict,
      resolvedAt: r.resolved_at,
      runTrace: r.run_trace,
      bettors: r.bettors ?? 0,
      totalVolumeUsdc: r.total_volume_usdc ?? 0,
      imageUrl: r.image_url ?? null,
    }));
    return NextResponse.json({ markets });
  } catch (err) {
    console.error("recent markets lookup failed", err);
    return NextResponse.json({ ok: false, error: "Lookup failed" }, { status: 500 });
  }
}
