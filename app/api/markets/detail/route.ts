import { NextResponse } from "next/server";
import { getDb } from "@/lib/d1";

interface MarketRow {
  market_id: string;
  question: string;
  creator: string;
  created_at: number;
  expires_at: number;
  resolved: number;
  verdict: string | null;
  resolved_at: number | null;
  run_trace: string | null;
  gatekeeper_approved: number | null;
  gatekeeper_reason: string | null;
  gatekeeper_checks: string | null;
  status: string | null;
  image_url: string | null;
  category: string | null;
  resolution_criteria: string | null;
  resolution_source: string | null;
}

interface StatsRow {
  market_id: string;
  bettors: number;
  bet_count: number;
  total_volume_usdc: number;
  yes_amount_usdc: number;
  no_amount_usdc: number;
  yes_shares: number;
  no_shares: number;
  first_bet_at: number | null;
  last_bet_at: number | null;
  updated_at: number;
}

interface EventRow {
  id: number;
  event_type: string;
  summary: string;
  detail: string | null;
  created_at: number;
}

interface BetRow {
  user: string;
  side: string;
  amount_usdc: number;
  shares: number;
  created_at: number;
}

/**
 * GET /api/markets/detail?marketId=<pda> — everything stored about one
 * prediction, in one read:
 * - market: the prediction_markets row (question, creator, times,
 *   verdict, runTrace, gatekeeper verdict + reason, status)
 * - stats: the prediction_market_stats rollup (bettors, bet count,
 *   total volume, per-side amounts/shares, first/last bet) — null
 *   when nobody has bet yet
 * - events: the prediction_agent_events for this market, oldest first
 *   (gatekeeper at creation, resolver at expiry, payouts after)
 * - bets: the individual bets (user, side, amount, shares, time),
 *   newest first, limit 50
 * Returns 400 when marketId is missing, 503 when the DB is down,
 * 404 when the market is not in the DB.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const marketId = url.searchParams.get("marketId")?.trim() || "";
  if (!marketId) {
    return NextResponse.json({ ok: false, error: "Missing marketId" }, { status: 400 });
  }
  const db = getDb();
  if (!db) {
    return NextResponse.json({ ok: false, error: "DB unavailable" }, { status: 503 });
  }
  try {
    const market = await db
      .prepare(
        `SELECT market_id, question, creator, created_at, expires_at,
                resolved, verdict, resolved_at, run_trace,
                gatekeeper_approved, gatekeeper_reason, gatekeeper_checks,
                status, image_url,
                category, resolution_criteria, resolution_source
         FROM prediction_markets
         WHERE market_id = ?`,
      )
      .bind(marketId)
      .first<MarketRow>();
    if (!market) {
      return NextResponse.json({ ok: false, error: "Market not found" }, { status: 404 });
    }
    const stats = await db
      .prepare(
        `SELECT market_id, bettors, bet_count, total_volume_usdc,
                yes_amount_usdc, no_amount_usdc, yes_shares, no_shares,
                first_bet_at, last_bet_at, updated_at
         FROM prediction_market_stats
         WHERE market_id = ?`,
      )
      .bind(marketId)
      .first<StatsRow>();
    const eventsRes = await db
      .prepare(
        `SELECT id, event_type, summary, detail, created_at
         FROM prediction_agent_events
         WHERE market_id = ?
         ORDER BY created_at ASC, id ASC`,
      )
      .bind(marketId)
      .all<EventRow>();
    const betsRes = await db
      .prepare(
        `SELECT user, side, amount_usdc, shares, created_at
         FROM prediction_bets
         WHERE market_id = ?
         ORDER BY created_at DESC, id DESC
         LIMIT 50`,
      )
      .bind(marketId)
      .all<BetRow>();
    // The Verifier's 5 checks, stored as JSON by the create flow.
    // Markets created before this landed (including the 15 curated
    // ones) have none — the card then shows the verdict + reason only.
    let gatekeeperChecks: { id: string; name: string; passed: boolean; reason: string }[] | null = null;
    if (market.gatekeeper_checks) {
      try {
        const parsed = JSON.parse(market.gatekeeper_checks) as unknown;
        if (Array.isArray(parsed)) {
          gatekeeperChecks = parsed
            .filter((c): c is Record<string, unknown> => typeof c === "object" && c !== null)
            .slice(0, 5)
            .map((c) => ({
              id: typeof c.id === "string" ? c.id : "check",
              name: typeof c.name === "string" ? c.name : "Check",
              passed: c.passed === true,
              reason: typeof c.reason === "string" ? c.reason : "",
            }));
        }
      } catch {
        gatekeeperChecks = null;
      }
    }
    return NextResponse.json({
      market: {
        marketId: market.market_id,
        question: market.question,
        creator: market.creator,
        createdAt: market.created_at,
        expiresAt: market.expires_at,
        resolved: market.resolved === 1,
        verdict: market.verdict,
        resolvedAt: market.resolved_at,
        runTrace: market.run_trace,
        gatekeeperApproved:
          market.gatekeeper_approved === null ? null : market.gatekeeper_approved === 1,
        gatekeeperReason: market.gatekeeper_reason,
        gatekeeperChecks,
        status: market.status ?? "live",
        imageUrl: market.image_url ?? null,
        category: market.category ?? null,
        resolutionCriteria: market.resolution_criteria ?? null,
        resolutionSource: market.resolution_source ?? null,
      },
      stats: stats
        ? {
            marketId: stats.market_id,
            bettors: stats.bettors,
            betCount: stats.bet_count,
            totalVolumeUsdc: stats.total_volume_usdc,
            yesAmountUsdc: stats.yes_amount_usdc,
            noAmountUsdc: stats.no_amount_usdc,
            yesShares: stats.yes_shares,
            noShares: stats.no_shares,
            firstBetAt: stats.first_bet_at,
            lastBetAt: stats.last_bet_at,
            updatedAt: stats.updated_at,
          }
        : null,
      events: (eventsRes.results ?? []).map((e) => ({
        id: e.id,
        eventType: e.event_type,
        summary: e.summary,
        detail: e.detail,
        createdAt: e.created_at,
      })),
      bets: (betsRes.results ?? []).map((b) => ({
        user: b.user,
        side: b.side,
        amountUsdc: b.amount_usdc,
        shares: b.shares,
        createdAt: b.created_at,
      })),
    });
  } catch (err) {
    console.error("market detail lookup failed", err);
    return NextResponse.json({ ok: false, error: "Lookup failed" }, { status: 500 });
  }
}
