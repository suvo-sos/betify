import { NextResponse } from "next/server";
import { getDb } from "@/lib/d1";

/**
 * POST /api/markets { marketId, question, creator, durationSecs,
 *   gatekeeperApproved?, gatekeeperReason?, status? } — records a
 * market in D1 (table prediction_markets). marketId is the on-chain
 * market PDA (base58) — the key every on-chain call needs. expires_at
 * is computed server-side from durationSecs. INSERT OR IGNORE: a
 * re-post of the same market is a no-op for the base row, but the
 * gatekeeper columns are always updated so the gatekeeper's verdict
 * is recorded even on a re-post.
 *
 * Gatekeeper record: when the client passes gatekeeperApproved /
 * gatekeeperReason, they are stored on the market row and a
 * "gatekeeper" event is written to prediction_agent_events — so the
 * agent's first step (approve or reject at creation) is in the DB.
 * A gatekeeper-REJECTED market never goes on-chain, so the client
 * posts it with a synthetic marketId and status "rejected"; it is
 * recorded the same way, marked rejected, and never resolves.
 * Returns { ok: true }. Fire-and-forget from the client: a failed
 * write must never block the create flow.
 */
export async function POST(req: Request) {
  let body: {
    marketId?: string;
    question?: string;
    creator?: string;
    durationSecs?: number;
    gatekeeperApproved?: boolean;
    gatekeeperReason?: string;
    status?: string;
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
  const hasGatekeeper = typeof body.gatekeeperApproved === "boolean";
  const gatekeeperApproved = hasGatekeeper ? (body.gatekeeperApproved ? 1 : 0) : null;
  const gatekeeperReason =
    typeof body.gatekeeperReason === "string" && body.gatekeeperReason.trim()
      ? body.gatekeeperReason.trim().slice(0, 500)
      : null;
  const status = body.status === "rejected" ? "rejected" : "live";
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
           (market_id, question, creator, created_at, expires_at, resolved,
            gatekeeper_approved, gatekeeper_reason, status, source)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, 'created')`,
      )
      .bind(marketId, question, creator, now, expiresAt, gatekeeperApproved, gatekeeperReason, status)
      .run();
    if (hasGatekeeper) {
      // The gatekeeper verdict belongs on the row even if the market
      // was already recorded (e.g. a re-post after creation). A row
      // first recorded as 'seen' (a devnet market the app displayed)
      // is upgraded here to a proper created row: source 'created'
      // and the real creator, so it is never mistaken for a stray
      // devnet market again.
      await db
        .prepare(
          `UPDATE prediction_markets
           SET gatekeeper_approved = ?, gatekeeper_reason = ?, status = ?,
               source = 'created', creator = ?
           WHERE market_id = ?`,
        )
        .bind(gatekeeperApproved, gatekeeperReason, status, creator, marketId)
        .run();
      // Agent workflow log: the gatekeeper is the agent's first step
      // for this market — approve or reject, with its reason.
      const summary = body.gatekeeperApproved
        ? `Gatekeeper approved: ${gatekeeperReason ?? "clear YES/NO outcome"}`
        : `Gatekeeper rejected: ${gatekeeperReason ?? "no clear outcome"}`;
      await db
        .prepare(
          `INSERT INTO prediction_agent_events
             (market_id, event_type, summary, detail, created_at)
           VALUES (?, 'gatekeeper', ?, NULL, ?)`,
        )
        .bind(marketId, summary, now)
        .run();
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("market record failed", err);
    return NextResponse.json({ ok: false, error: "Record failed" }, { status: 500 });
  }
}

/**
 * PATCH /api/markets { marketId, verdict, runTrace? } — marks a market
 * resolved in D1 once the Resolver has settled it (or cancelled it).
 * verdict is "yes" | "no" | "cancel". runTrace is the resolver run's
 * steps as a JSON string, stored so the user can re-open the agent run
 * later. Returns { ok: true }.
 */
export async function PATCH(req: Request) {
  let body: { marketId?: string; verdict?: string; runTrace?: string } = {};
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
  const runTrace =
    typeof body.runTrace === "string" && body.runTrace.length > 0
      ? body.runTrace.slice(0, 100_000)
      : null;
  const db = getDb();
  if (!db) {
    return NextResponse.json({ ok: false, error: "DB unavailable" }, { status: 503 });
  }
  try {
    if (runTrace !== null) {
      await db
        .prepare(
          `UPDATE prediction_markets
           SET resolved = 1, verdict = ?, resolved_at = ?, run_trace = ?
           WHERE market_id = ?`,
        )
        .bind(verdict, Date.now(), runTrace, marketId)
        .run();
    } else {
      await db
        .prepare(
          `UPDATE prediction_markets
           SET resolved = 1, verdict = ?, resolved_at = ?
           WHERE market_id = ?`,
        )
        .bind(verdict, Date.now(), marketId)
        .run();
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("market resolve record failed", err);
    return NextResponse.json({ ok: false, error: "Record failed" }, { status: 500 });
  }
}
