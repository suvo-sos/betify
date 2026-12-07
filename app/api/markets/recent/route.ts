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
}

/**
 * GET /api/markets/recent?creator=<address>&limit=10 — markets this
 * creator made whose expires_at is in the past, most recent first
 * (default 10, max 20). Includes resolved ones with their verdict, so
 * the "Recently ended" section can show YES won / NO won / Cancelled
 * next to markets still waiting for the AI. runTrace is the saved
 * resolver run (JSON steps) when one was stored. Returns
 * { markets: [{ marketId, question, creator, expiresAt, resolved,
 *   verdict, resolvedAt, runTrace }] }.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const creator = url.searchParams.get("creator")?.trim() || "";
  if (!creator) {
    return NextResponse.json({ ok: false, error: "Missing creator" }, { status: 400 });
  }
  const limitRaw = parseInt(url.searchParams.get("limit") || "10", 10);
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 20) : 10;
  const db = getDb();
  if (!db) {
    return NextResponse.json({ ok: false, error: "DB unavailable" }, { status: 503 });
  }
  try {
    const res = await db
      .prepare(
        `SELECT market_id, question, creator, expires_at, resolved, verdict, resolved_at, run_trace
         FROM prediction_markets
         WHERE creator = ? AND expires_at <= ?
         ORDER BY expires_at DESC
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
    }));
    return NextResponse.json({ markets });
  } catch (err) {
    console.error("recent markets lookup failed", err);
    return NextResponse.json({ ok: false, error: "Lookup failed" }, { status: 500 });
  }
}
