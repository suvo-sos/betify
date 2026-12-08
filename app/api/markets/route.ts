import { NextResponse } from "next/server";
import { getDb } from "@/lib/d1";

/**
 * POST /api/markets { marketId, question, creator, durationSecs?,
 *   expiresAt?, startAt?, resolutionCriteria?, resolutionSource?,
 *   imageUrl?, gatekeeperApproved?, gatekeeperReason?,
 *   verifierApproved?, verifierReason?, status? } — records a market
 * in D1 (table prediction_markets). marketId is the on-chain market
 * PDA (base58) — the key every on-chain call needs. expires_at is
 * computed server-side from durationSecs, or taken from an explicit
 * expiresAt (the Upcoming flow sends exact start/end times).
 * imageUrl is the optional cover image (Cloudinary-hosted URL or a
 * pasted image link, capped at 500 chars, http(s) only) — stored in
 * image_url and shown as the card banner.
 * INSERT OR IGNORE: a re-post of the same market is a no-op for the
 * base row, but the gatekeeper/verifier columns are always updated so
 * the agent's verdict is recorded even on a re-post.
 *
 * Gatekeeper record: when the client passes gatekeeperApproved /
 * gatekeeperReason, they are stored on the market row and a
 * "gatekeeper" event is written to prediction_agent_events — so the
 * agent's first step (approve or reject at creation) is in the DB.
 * A gatekeeper-REJECTED market never goes on-chain, so the client
 * posts it with a synthetic marketId and status "rejected"; it is
 * recorded the same way, marked rejected, and never resolves.
 *
 * Verifier record: when the client passes verifierApproved /
 * verifierReason, they are stored the same way and a "verifier" event
 * is written. A verifier-APPROVED market is listed with status
 * "upcoming" (synthetic marketId — not on-chain yet); a verifier-
 * REJECTED one is recorded with status "rejected" and never lists.
 * Returns { ok: true }. Fire-and-forget from the client: a failed
 * write must never block the create flow.
 */
export async function POST(req: Request) {
  let body: {
    marketId?: string;
    question?: string;
    creator?: string;
    durationSecs?: number;
    expiresAt?: number;
    startAt?: number;
    resolutionCriteria?: string;
    resolutionSource?: string;
    imageUrl?: string;
    gatekeeperApproved?: boolean;
    gatekeeperReason?: string;
    verifierApproved?: boolean;
    verifierReason?: string;
    verifierChecks?: unknown;
    status?: string;
    category?: string;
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
  const expiresAtRaw = body.expiresAt;
  const hasDuration =
    Number.isFinite(durationSecs) && (durationSecs as number) > 0;
  const hasExpiresAt =
    Number.isFinite(expiresAtRaw) && (expiresAtRaw as number) > 0;
  if (!marketId || !question || !creator || (!hasDuration && !hasExpiresAt)) {
    return NextResponse.json({ ok: false, error: "Missing marketId, question, creator or durationSecs/expiresAt" }, { status: 400 });
  }
  const hasGatekeeper = typeof body.gatekeeperApproved === "boolean";
  const gatekeeperApproved = hasGatekeeper ? (body.gatekeeperApproved ? 1 : 0) : null;
  const gatekeeperReason =
    typeof body.gatekeeperReason === "string" && body.gatekeeperReason.trim()
      ? body.gatekeeperReason.trim().slice(0, 500)
      : null;
  const hasVerifier = typeof body.verifierApproved === "boolean";
  const verifierApproved = hasVerifier ? (body.verifierApproved ? 1 : 0) : null;
  const verifierReason =
    typeof body.verifierReason === "string" && body.verifierReason.trim()
      ? body.verifierReason.trim().slice(0, 500)
      : null;
  // The Verifier's 5 checks, for the "View agent process" card. The
  // client sends the checks the agent filed; the server validates the
  // shape (max 5, each with id/name/passed/reason) and stores the JSON
  // so the detail page can render the full process, not just the final
  // verdict. Anything malformed is dropped, never stored.
  const verifierChecks = Array.isArray(body.verifierChecks)
    ? (body.verifierChecks as unknown[])
        .filter(
          (c): c is { id: unknown; name: unknown; passed: unknown; reason: unknown } =>
            typeof c === "object" && c !== null,
        )
        .slice(0, 5)
        .map((c) => ({
          id: typeof c.id === "string" ? c.id.slice(0, 40) : "check",
          name: typeof c.name === "string" ? c.name.slice(0, 80) : "Check",
          passed: c.passed === true,
          reason: typeof c.reason === "string" ? c.reason.slice(0, 500) : "",
        }))
    : [];
  const gatekeeperChecks =
    verifierChecks.length > 0
      ? JSON.stringify(verifierChecks).slice(0, 10_000)
      : null;
  // Status is derived from the verifier, never trusted from the client:
  // POST only ever creates an Upcoming (approved) or Rejected row.
  // A 'live' row only comes from the PATCH flip after a real on-chain
  // open, so a client can never inject a fake live market here.
  const status = verifierApproved === 0 ? "rejected" : "upcoming";
  // pm-AMM market names cap at 64 chars; the client enforces it too,
  // but the server is the backstop.
  if (question.length > 64) {
    return NextResponse.json({ ok: false, error: "Question too long (max 64 chars)" }, { status: 400 });
  }
  const startAt =
    Number.isFinite(body.startAt) && (body.startAt as number) > 0
      ? (body.startAt as number)
      : null;
  const resolutionCriteria =
    typeof body.resolutionCriteria === "string" && body.resolutionCriteria.trim()
      ? body.resolutionCriteria.trim().slice(0, 500)
      : null;
  const resolutionSource =
    typeof body.resolutionSource === "string" && body.resolutionSource.trim()
      ? body.resolutionSource.trim().slice(0, 200)
      : null;
  // Cover image: a Cloudinary-hosted URL or a pasted image link.
  // http(s) only, capped at 500 chars; anything else is dropped
  // rather than stored.
  const imageUrl =
    typeof body.imageUrl === "string" && /^https?:\/\//i.test(body.imageUrl.trim())
      ? body.imageUrl.trim().slice(0, 500)
      : null;
  // Category: one of the five shelves (Crypto, Macro, Politics, Tech,
  // Culture). Anything else is dropped to NULL rather than stored.
  const CATEGORIES = ["Crypto", "Macro", "Politics", "Tech", "Culture"] as const;
  const category =
    typeof body.category === "string" &&
    (CATEGORIES as readonly string[]).includes(body.category.trim())
      ? body.category.trim()
      : null;
  const now = Date.now();
  const expiresAt = hasExpiresAt
    ? (expiresAtRaw as number)
    : now + (durationSecs as number) * 1000;
  const db = getDb();
  if (!db) {
    return NextResponse.json({ ok: false, error: "DB unavailable" }, { status: 503 });
  }
  try {
    await db
      .prepare(
        `INSERT OR IGNORE INTO prediction_markets
           (market_id, question, creator, created_at, expires_at, resolved,
            gatekeeper_approved, gatekeeper_reason, gatekeeper_checks, status, source,
            start_time, resolution_criteria, resolution_source,
            verifier_approved, verifier_reason, image_url, category)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 'created', ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(marketId, question, creator, now, expiresAt, gatekeeperApproved, gatekeeperReason, gatekeeperChecks, status, startAt, resolutionCriteria, resolutionSource, verifierApproved, verifierReason, imageUrl, category)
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
           SET gatekeeper_approved = ?, gatekeeper_reason = ?, gatekeeper_checks = COALESCE(?, gatekeeper_checks), status = ?,
               source = 'created', creator = ?
           WHERE market_id = ?`,
        )
        .bind(gatekeeperApproved, gatekeeperReason, gatekeeperChecks, status, creator, marketId)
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
    if (hasVerifier) {
      // Same pattern for the Verify agent: the verdict belongs on the
      // row even on a re-post, and the run is in the workflow log.
      await db
        .prepare(
          `UPDATE prediction_markets
           SET verifier_approved = ?, verifier_reason = ?, status = ?
           WHERE market_id = ?`,
        )
        .bind(verifierApproved, verifierReason, status, marketId)
        .run();
      const summary = body.verifierApproved
        ? `Verifier approved: ${verifierReason ?? "clear verifiable market"}`
        : `Verifier rejected: ${verifierReason ?? "not listable"}`;
      await db
        .prepare(
          `INSERT INTO prediction_agent_events
             (market_id, event_type, summary, detail, created_at)
           VALUES (?, 'verifier', ?, NULL, ?)`,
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
 * Compute one payout row per winning bettor for a market that just got
 * a YES/NO verdict: payout_usdc = their winning-side shares (each
 * winning token is worth 1 mUSDC). Bets are aggregated per bettor
 * (SUM(shares)) — a bettor who bet twice on the winning side is paid
 * for BOTH bets, not just the first. INSERT OR IGNORE on the unique
 * (market_id, user, side) index means a re-run never double-pays.
 * Losing-side bettors get NO row; cancelled markets get none.
 */
async function computePayouts(
  db: NonNullable<ReturnType<typeof getDb>>,
  marketId: string,
  verdict: "yes" | "no",
) {
  const bets = await db
    .prepare(
      `SELECT user, side, SUM(shares) AS shares
       FROM prediction_bets
       WHERE market_id = ? AND side = ?
       GROUP BY user, side`,
    )
    .bind(marketId, verdict)
    .all<{ user: string; side: string; shares: number }>();
  for (const bet of bets.results ?? []) {
    await db
      .prepare(
        `INSERT OR IGNORE INTO prediction_payouts
           (market_id, user, side, shares, payout_usdc, claimed, created_at)
         VALUES (?, ?, ?, ?, ?, 0, ?)`,
      )
      .bind(marketId, bet.user, bet.side, bet.shares, bet.shares, Date.now())
      .run();
  }
}

/**
 * PATCH /api/markets { marketId, verdict, runTrace? } — marks a market
 * resolved in D1 once the Resolver has settled it (or cancelled it).
 * verdict is "yes" | "no" | "cancel". runTrace is the resolver run's
 * steps as a JSON string, stored so the user can re-open the agent run
 * later. Returns { ok: true }.
 *
 * First writer wins: the verdict update only applies while the market
 * is still unresolved (`resolved = 0`), so a second resolver — another
 * tab, another device, or the scheduled agent-cron — can never
 * overwrite the verdict the first one recorded. The run_trace update
 * is separate and unconditional, so the run is still saved when the
 * verdict itself was already recorded by the on-chain resolve step
 * (see resolve() in components/prediction-markets.tsx, which PATCHes
 * the verdict first and the run trace afterwards).
 *
 * Payouts: when this PATCH is the first to record a YES/NO verdict,
 * the winners' payout rows are computed here, from prediction_bets —
 * the browser resolve path is the one that usually settles a market,
 * and the agent-cron only picks up still-unresolved rows, so without
 * this no browser-resolved market would ever pay its winners.
 *
 * PATCH /api/markets { marketId, newMarketId, expiresAt? } — opens an Upcoming
 * market: flips the row (created at verify time with a synthetic id)
 * to the real on-chain PDA and status 'live'. expiresAt is the real
 * on-chain end (open-time + duration), which is later than the planned
 * end when the creator opens late. The caller creates the market
 * on-chain first, then flips the row — so one row follows the market
 * from Upcoming to live, and it never shows in "Recently ended" or the
 * agent-cron's due list while it is still upcoming.
 */
export async function PATCH(req: Request) {
  let body: { marketId?: string; verdict?: string; runTrace?: string; newMarketId?: string; expiresAt?: number } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    body = {};
  }
  const marketId = (body.marketId || "").trim();
  const newMarketId = (body.newMarketId || "").trim();
  const db = getDb();
  if (!db) {
    return NextResponse.json({ ok: false, error: "DB unavailable" }, { status: 503 });
  }
  // Open an Upcoming market: same row, real PDA, now live.
  if (newMarketId && !body.verdict) {
    if (!marketId) {
      return NextResponse.json({ ok: false, error: "Missing marketId" }, { status: 400 });
    }
    // The on-chain market ends at open-time + duration, not at the
    // originally planned end — opening late leaves the stored
    // expires_at in the past while the market is still live, so the
    // client passes the real end time and it is stored here.
    const newExpiresAt =
      Number.isFinite(body.expiresAt) && (body.expiresAt as number) > 0
        ? (body.expiresAt as number)
        : null;
    try {
      await db
        .prepare(
          `UPDATE prediction_markets
           SET market_id = ?, status = 'live',
               expires_at = COALESCE(?, expires_at)
           WHERE market_id = ? AND status = 'upcoming'`,
        )
        .bind(newMarketId, newExpiresAt, marketId)
        .run();
      return NextResponse.json({ ok: true });
    } catch (err) {
      console.error("market open record failed", err);
      return NextResponse.json({ ok: false, error: "Record failed" }, { status: 500 });
    }
  }
  const verdict = (body.verdict || "").trim();
  if (!marketId || (verdict !== "yes" && verdict !== "no" && verdict !== "cancel")) {
    return NextResponse.json({ ok: false, error: "Missing marketId or invalid verdict" }, { status: 400 });
  }
  const runTrace =
    typeof body.runTrace === "string" && body.runTrace.length > 0
      ? body.runTrace.slice(0, 100_000)
      : null;
  try {
    // First writer wins for the verdict (see header comment). The
    // run_trace is saved regardless, so a run is never lost when the
    // verdict was already recorded by an earlier PATCH.
    const updated = await db
      .prepare(
        `UPDATE prediction_markets
         SET resolved = 1, verdict = ?, resolved_at = ?
         WHERE market_id = ? AND resolved = 0`,
      )
      .bind(verdict, Date.now(), marketId)
      .run();
    const firstWrite = (updated.meta?.changes ?? 0) === 1;
    if (runTrace !== null) {
      await db
        .prepare(
          `UPDATE prediction_markets
           SET run_trace = ?
           WHERE market_id = ?`,
        )
        .bind(runTrace, marketId)
        .run();
    }
    // Payouts only from the first YES/NO verdict: a later PATCH for
    // the same market (run trace, or a second resolver) must not
    // recompute them — INSERT OR IGNORE would guard the rows anyway,
    // but skipping the work keeps the first verdict authoritative.
    if (firstWrite && (verdict === "yes" || verdict === "no")) {
      try {
        await computePayouts(db, marketId, verdict);
      } catch (err) {
        console.error("payout compute failed", err);
      }
    }
    return NextResponse.json({ ok: true, firstWrite });
  } catch (err) {
    console.error("market resolve record failed", err);
    return NextResponse.json({ ok: false, error: "Record failed" }, { status: 500 });
  }
}
