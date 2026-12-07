import { NextResponse } from "next/server";
import { getDb } from "@/lib/d1";

interface ExpiredRow {
  market_id: string;
  question: string;
  creator: string;
  expires_at: number;
  resolution_criteria: string | null;
  resolution_source: string | null;
  image_url: string | null;
}

/**
 * GET /api/markets/expired?creator=<address> — LIVE markets this creator made
 * that have expired but are not yet marked resolved in D1, soonest-expiring
 * first. The status filter matters: 'upcoming' rows (synthetic ids, never
 * on-chain) and 'rejected' rows must never reach the auto-resolver — their
 * ids are not PDAs, so the resolver would mark them cancelled and they
 * would then leak into "Recently ended" as ghost ended markets. The
 * auto-resolver runs on these on page load, so a market that ended before
 * the page opened is still settled. Returns
 * { markets: [{ marketId, question, creator, expiresAt, criteria, source }] }
 * — criteria/source are the stored resolution data (may be null for
 * markets created before those fields existed); the resolver judges
 * from the question alone when they are absent.
 */
export async function GET(req: Request) {
  const creator = new URL(req.url).searchParams.get("creator")?.trim() || "";
  if (!creator) {
    return NextResponse.json({ ok: false, error: "Missing creator" }, { status: 400 });
  }
  const db = getDb();
  if (!db) {
    return NextResponse.json({ ok: false, error: "DB unavailable" }, { status: 503 });
  }
  try {
    const res = await db
      .prepare(
        `SELECT market_id, question, creator, expires_at, resolution_criteria, resolution_source, image_url
         FROM prediction_markets
         WHERE creator = ? AND resolved = 0 AND status = 'live' AND expires_at <= ?
         ORDER BY expires_at ASC`,
      )
      .bind(creator, Date.now())
      .all<ExpiredRow>();
    const markets = (res.results ?? []).map((r) => ({
      marketId: r.market_id,
      question: r.question,
      creator: r.creator,
      expiresAt: r.expires_at,
      criteria: r.resolution_criteria ?? undefined,
      source: r.resolution_source ?? undefined,
      imageUrl: r.image_url ?? null,
    }));
    return NextResponse.json({ markets });
  } catch (err) {
    console.error("expired markets lookup failed", err);
    return NextResponse.json({ ok: false, error: "Lookup failed" }, { status: 500 });
  }
}
