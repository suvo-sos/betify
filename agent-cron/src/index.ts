/**
 * betify-agent — the scheduled resolver agent for Betify.
 *
 * Runs on a Cloudflare Cron Trigger every 5 minutes. On each tick it
 * finds prediction markets whose end time passed 5+ minutes ago and are
 * still unresolved, asks the app's server agent (POST /api/agent, kind
 * "resolve") to declare the winner, and saves the winner in D1. The
 * app's "Recently ended" section reads the verdict + saved run trace
 * from the same table.
 *
 * The agent logic lives in the app now (router-first, 5 checks, one
 * search at most) — this Worker is only a thin client that calls it,
 * so the browser and the cron always resolve the same way. No Firecrawl
 * key and no Kilo calls live here anymore.
 *
 * This Worker does NOT settle anything on-chain: only the market
 * creator can sign resolveMarket, and their key lives in their browser.
 * The creator settles on-chain from the app later; this Worker only
 * decides and records the winner, on a fixed schedule, whether or not
 * anyone has the page open.
 *
 * The site URL defaults to the live site; override with the
 * BETIFY_SITE_URL secret to point it at another deploy. The site must
 * already run the new resolve agent, or every call fails as an error
 * and the markets stay unresolved for the next tick.
 */
// ---- Minimal D1 surface (no @cloudflare/workers-types installed) ----
interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  all<T = Record<string, unknown>>(): Promise<{
    results?: T[];
    success: boolean;
  }>;
  run(): Promise<{ success: boolean; meta?: { changes?: number } }>;
}

interface D1Database {
  prepare(query: string): D1PreparedStatement;
}

interface Env {
  DB: D1Database;
  BETIFY_SITE_URL?: string;
}

// ---- Resolver types (same shape as lib/resolver.ts in the app) ----
type ResolverVerdict = "yes" | "no" | "cancel";

/** What the resolver needs: the market's question, its stored
 *  resolution data when available, and its end time. */
interface ResolveInput {
  question: string;
  criteria?: string;
  source?: string;
  expiresAtMs: number;
}

/** One item of the 5-step outcome checklist. */
interface ResolveCheck {
  id: string;
  name: string;
  passed: boolean;
  reason: string;
  skipped?: boolean;
}

interface ResolverResult {
  verdict: ResolverVerdict;
  reason: string;
  sources: string[];
  /** The 5-step checklist, in order. Present on a real verdict. */
  checks?: ResolveCheck[];
  /**
   * Set when the agent FAILED to check the market — this is NOT a real
   * CANCEL. The verdict stays "cancel" (fail-closed), but runTick must
   * NOT record it: the market stays unresolved and retries next tick.
   */
  error?: string;
}

interface ResolverStep {
  kind: "agent" | "tool" | "result" | "verdict" | "check";
  text: string;
  tool?: string;
  query?: string;
  sources?: { title: string; url: string; snippet: string }[];
  /** For "check" steps: whether the item passed. */
  passed?: boolean;
  /** For "check" steps: the item does not apply — rendered neutrally. */
  skipped?: boolean;
}

const FALLBACK: ResolverResult = {
  verdict: "cancel",
  reason: "Resolver could not verify the outcome.",
  sources: [],
};

const RESOLVE_DELAY_MS = 5 * 60 * 1000;
const PER_TICK_LIMIT = 5;
const RUN_TRACE_MAX_CHARS = 100_000;
/** The agent can take a while on a news market (search + page read + judge). */
const RESOLVE_TIMEOUT_MS = 180_000;

function text(v: unknown): string {
  return typeof v === "string" ? v : "";
}

/**
 * The resolver agent, via the app's server agent (POST /api/agent,
 * kind "resolve"). The app does the routing, evidence gathering and
 * judging; this Worker only streams the NDJSON events into steps and
 * returns the verdict. A failure here is an ERROR, never a real
 * CANCEL — the market stays unresolved and retries next tick.
 */
async function resolveMarketWithAI(
  input: ResolveInput,
  siteUrl: string,
  onStep: (step: ResolverStep) => void,
): Promise<ResolverResult> {
  const emit = (step: ResolverStep) => {
    try {
      onStep(step);
    } catch {
      // A broken listener must never break the run.
    }
  };
  let sources: string[] = [];
  const failCheck = (reason: string): ResolverResult => {
    emit({ kind: "verdict", text: `Could not check — ${reason}` });
    return { verdict: "cancel", reason, sources, error: reason };
  };

  emit({
    kind: "agent",
    text: `Declaring the winner with the agent loop: "${input.question}"`,
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RESOLVE_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`${siteUrl.replace(/\/$/, "")}/api/agent`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: "resolve",
        market: {
          question: input.question,
          criteria: input.criteria ?? "",
          source: input.source ?? "",
          endAtMs: input.expiresAtMs,
        },
      }),
      signal: controller.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    if (e instanceof Error && e.name === "AbortError") {
      return failCheck("The agent run timed out.");
    }
    return failCheck("Could not reach the agent.");
  }

  if (!res.ok) {
    clearTimeout(timer);
    let detail = `The agent returned ${res.status}.`;
    try {
      const j = (await res.json()) as { error?: unknown };
      if (typeof j.error === "string" && j.error.trim()) detail = j.error;
    } catch {
      // keep the status message
    }
    return failCheck(detail);
  }

  type AgentEvent =
    | { t: "text"; d: string }
    | { t: "tool"; d: { name: string; input: Record<string, unknown> } }
    | {
        t: "result";
        d: {
          name: string;
          input: Record<string, unknown>;
          summary: string;
          sources: { title: string; url: string; snippet: string }[];
        };
      }
    | {
        t: "verdict";
        d: {
          verdict: ResolverVerdict;
          reason: string;
          checks: ResolveCheck[];
          sources: string[];
          steps: number;
        };
      }
    | { t: "error"; d: string };

  const toolStep = (
    name: string,
    input: Record<string, unknown>,
  ): { tool: string; text: string; query?: string } => {
    if (name === "search_web") {
      const q = text(input.query);
      return {
        tool: "web_search",
        text: q ? `Searching the web for "${q}"` : "Searching the web",
        query: q || undefined,
      };
    }
    if (name === "read_page") {
      const u = text(input.url);
      return {
        tool: "read_page",
        text: u ? `Reading ${u}` : "Reading a page",
        query: u || undefined,
      };
    }
    if (name === "get_time") {
      return { tool: "current_time", text: "Reading the clock" };
    }
    if (name === "get_price") {
      const c = text(input.coin);
      return {
        tool: "coin_price",
        text: c ? `Reading the ${c} price` : "Reading the coin price",
        query: c || undefined,
      };
    }
    return { tool: name, text: `Calling ${name}` };
  };

  let verdict: ResolverResult | null = null;
  let runError: string | null = null;
  let buffer = "";

  const handleLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let ev: AgentEvent;
    try {
      ev = JSON.parse(trimmed) as AgentEvent;
    } catch {
      return;
    }
    if (ev.t === "text") {
      const t = typeof ev.d === "string" ? ev.d.trim() : "";
      if (t) emit({ kind: "agent", text: t });
      return;
    }
    if (ev.t === "tool") {
      const { tool, text: t, query } = toolStep(ev.d.name, ev.d.input ?? {});
      emit({ kind: "tool", tool, query, text: t });
      return;
    }
    if (ev.t === "result") {
      const { tool, query } = toolStep(ev.d.name, ev.d.input ?? {});
      emit({
        kind: "result",
        tool,
        query,
        text: ev.d.summary,
        sources: Array.isArray(ev.d.sources) ? ev.d.sources : [],
      });
      return;
    }
    if (ev.t === "verdict") {
      const checks = Array.isArray(ev.d.checks) ? ev.d.checks : [];
      for (const c of checks) {
        emit({
          kind: "check",
          text: `${c.name} — ${c.reason}`,
          passed: c.passed,
          ...(c.skipped ? { skipped: true as const } : {}),
        });
      }
      emit({
        kind: "verdict",
        text:
          ev.d.verdict === "yes"
            ? `YES won — ${ev.d.reason}`
            : ev.d.verdict === "no"
              ? `NO won — ${ev.d.reason}`
              : `Cancelled — ${ev.d.reason}`,
      });
      sources = Array.isArray(ev.d.sources) ? ev.d.sources : [];
      verdict = {
        verdict:
          ev.d.verdict === "yes" || ev.d.verdict === "no"
            ? ev.d.verdict
            : "cancel",
        reason: text(ev.d.reason) || "No reason given.",
        sources,
        checks,
      };
      return;
    }
    if (ev.t === "error") {
      runError = text(ev.d) || "The agent run failed.";
    }
  };

  try {
    const reader = res.body?.getReader();
    if (!reader) {
      return failCheck("The agent returned no stream.");
    }
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl = buffer.indexOf("\n");
      while (nl !== -1) {
        handleLine(buffer.slice(0, nl));
        buffer = buffer.slice(nl + 1);
        nl = buffer.indexOf("\n");
      }
    }
    if (buffer.trim()) handleLine(buffer);
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") {
      return failCheck("The agent run timed out.");
    }
    if (!verdict) {
      return failCheck("The agent stream broke before a verdict.");
    }
  } finally {
    clearTimeout(timer);
  }

  if (!verdict) {
    return failCheck(runError ?? "The agent did not reach a verdict.");
  }
  return verdict;
}

interface DueMarket {
  market_id: string;
  question: string;
  creator: string;
  expires_at: number;
  resolution_criteria: string | null;
  resolution_source: string | null;
}

async function runTick(env: Env): Promise<void> {
  // The agent lives in the app now; the cron only calls it. The site
  // must already run the new resolve agent, or every call fails as an
  // error and the markets stay unresolved for the next tick.
  const siteUrl = env.BETIFY_SITE_URL?.trim() || "https://betify.suvo-pad.workers.dev";
  // Only markets whose end time passed 5+ minutes ago: the outcome
  // needs time to land in the news first.
  const dueBefore = Date.now() - RESOLVE_DELAY_MS;
  let rows: DueMarket[];
  try {
    const res = await env.DB.prepare(
      `SELECT market_id, question, creator, expires_at, resolution_criteria, resolution_source
       FROM prediction_markets
       WHERE resolved = 0 AND status IN ('live', 'upcoming') AND expires_at <= ?
       ORDER BY expires_at ASC
       LIMIT ?`,
    )
      .bind(dueBefore, PER_TICK_LIMIT)
      .all<DueMarket>();
    rows = res.results ?? [];
  } catch (err) {
    console.log(`[betify-agent] D1 query failed: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }
  if (rows.length === 0) {
    console.log("[betify-agent] tick: 0 markets due, nothing to resolve.");
    return;
  }

  let settled = 0;
  let cancelled = 0;
  // One at a time: the agent run is slow and rate-limited.
  for (const row of rows) {
    const steps: ResolverStep[] = [];
    let result: ResolverResult;
    try {
      result = await resolveMarketWithAI(
        {
          question: row.question,
          criteria: row.resolution_criteria ?? undefined,
          source: row.resolution_source ?? undefined,
          expiresAtMs: row.expires_at,
        },
        siteUrl,
        (step) => steps.push(step),
      );
    } catch {
      // Any unexpected failure fails to CANCEL — never guess a winner,
      // and never leave the market stuck.
      steps.push({
        kind: "verdict",
        text: "Cancelled — Resolver could not verify the outcome.",
      });
      result = { ...FALLBACK, sources: [] };
    }
    // A broken check (result.error) is NOT a real cancellation — do not
    // record it. The market stays unresolved and retries next tick.
    if (result.error) {
      console.log(
        `[betify-agent] ${row.market_id} could not be checked (${result.error}) — leaving unresolved for the next tick.`,
      );
      continue;
    }
    const runTrace = JSON.stringify(steps).slice(0, RUN_TRACE_MAX_CHARS);
    try {
      // First writer wins: only record the verdict while the market
      // is still unresolved. A browser auto-resolve (or another tick)
      // may have recorded it first — then this tick must NOT overwrite
      // that verdict, log a second resolver event, or recompute
      // payouts for a different side.
      const updated = await env.DB.prepare(
        `UPDATE prediction_markets
         SET resolved = 1, verdict = ?, resolved_at = ?, run_trace = ?
         WHERE market_id = ? AND resolved = 0`,
      )
        .bind(result.verdict, Date.now(), runTrace, row.market_id)
        .run();
      if ((updated.meta?.changes ?? 0) !== 1) {
        console.log(
          `[betify-agent] ${row.market_id} was already resolved elsewhere — skipping event + payouts.`,
        );
        continue;
      }
      if (result.verdict === "cancel") cancelled += 1;
      else settled += 1;
    } catch (err) {
      console.log(
        `[betify-agent] failed to record verdict for ${row.market_id}: ${err instanceof Error ? err.message : String(err)}`,
      );
      continue;
    }
    // Agent workflow log: the resolver is the agent's second step for
    // this market — the verdict plus the full run trace, so the whole
    // "how the agent decided" can be read back from one table. A
    // failed event insert is only logged; the verdict is already
    // recorded and must never be blocked by it.
    try {
      const verdictLabel =
        result.verdict === "yes"
          ? "YES won"
          : result.verdict === "no"
            ? "NO won"
            : "Cancelled";
      await env.DB.prepare(
        `INSERT INTO prediction_agent_events
           (market_id, event_type, summary, detail, created_at)
         VALUES (?, 'resolver', ?, ?, ?)`,
      )
        .bind(
          row.market_id,
          `Resolver declared ${verdictLabel}: ${result.reason}`,
          runTrace,
          Date.now(),
        )
        .run();
    } catch (err) {
      console.log(
        `[betify-agent] failed to log resolver event for ${row.market_id}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    // Payouts: each winning token is worth 1 mUSDC, so a winner's
    // payout = their winning-side shares (already human units).
    // pm-AMM is claim-based — the app cannot push money to winners;
    // this only records what each winner is owed so the app can show
    // it and each winner claims it themselves with one tap.
    // Losing-side bettors get NO payout row (they won 0). Cancelled
    // markets get no payouts at all (cancel = refund everyone
    // off-chain, no winners). INSERT OR IGNORE on the unique
    // (market_id, user, side) index means a re-run never double-pays.
    if (result.verdict === "yes" || result.verdict === "no") {
      try {
        // One row per winning BETTOR: bets are aggregated per user
        // (SUM(shares)) — a bettor who bet twice on the winning side
        // is paid for BOTH bets, not just the first.
        const bets = await env.DB.prepare(
          `SELECT user, side, SUM(shares) AS shares
           FROM prediction_bets
           WHERE market_id = ? AND side = ?
           GROUP BY user, side`,
        )
          .bind(row.market_id, result.verdict)
          .all<{ user: string; side: string; shares: number }>();
        // Only rows actually inserted this tick count as paid:
        // INSERT OR IGNORE reports changes = 0 for a bettor already
        // paid, so a re-run can never double-pay or double-count.
        const paid: { user: string; payout_usdc: number }[] = [];
        for (const bet of bets.results ?? []) {
          const inserted = await env.DB.prepare(
            `INSERT OR IGNORE INTO prediction_payouts
               (market_id, user, side, shares, payout_usdc, claimed, created_at)
             VALUES (?, ?, ?, ?, ?, 0, ?)`,
          )
            .bind(
              row.market_id,
              bet.user,
              bet.side,
              bet.shares,
              bet.shares,
              Date.now(),
            )
            .run();
          if ((inserted.meta?.changes ?? 0) === 1) {
            paid.push({ user: bet.user, payout_usdc: bet.shares });
          }
        }
        const totalPaid =
          Math.round(paid.reduce((s, p) => s + p.payout_usdc, 0) * 100) / 100;
        console.log(
          `[betify-agent] payouts for ${row.market_id}: ${paid.length} winning bettor(s), ${result.verdict.toUpperCase()} won.`,
        );
        // Agent workflow log: the payout is the agent's third step —
        // who won and how much, so the money trail is in the DB.
        if (paid.length > 0) {
          try {
            await env.DB.prepare(
              `INSERT INTO prediction_agent_events
                 (market_id, event_type, summary, detail, created_at)
               VALUES (?, 'payout', ?, ?, ?)`,
            )
              .bind(
                row.market_id,
                `Paid out $${totalPaid} to ${paid.length} winner(s)`,
                JSON.stringify(paid),
                Date.now(),
              )
              .run();
          } catch (err) {
            console.log(
              `[betify-agent] failed to log payout event for ${row.market_id}: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }
      } catch (err) {
        console.log(
          `[betify-agent] failed to compute payouts for ${row.market_id}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }
  // Backfill: markets the BROWSER already resolved (auto-resolve,
  // manual AI Resolve, or a manual YES/NO) record their verdict in D1
  // via PATCH /api/markets, which now computes payouts itself — but
  // rows resolved BEFORE that fix shipped have a verdict and no payout
  // rows, and this tick's due query (resolved = 0) never sees them.
  // So sweep resolved YES/NO markets that still have no payouts and
  // compute them. INSERT OR IGNORE + the per-bettor aggregate make
  // this safe to run every tick: a market already paid gets zero new
  // rows and is skipped next time by the NOT EXISTS check. The
  // winning-side-bets EXISTS matters too: a market where NOBODY bet
  // the winning side can never have payouts, so without it those rows
  // sit in the LIMIT window every tick and starve newer markets that
  // do have winners to pay.
  try {
    const missing = await env.DB.prepare(
      `SELECT market_id, verdict
       FROM prediction_markets
       WHERE resolved = 1 AND verdict IN ('yes', 'no')
         AND NOT EXISTS (
           SELECT 1 FROM prediction_payouts p
           WHERE p.market_id = prediction_markets.market_id
         )
         AND EXISTS (
           SELECT 1 FROM prediction_bets b
           WHERE b.market_id = prediction_markets.market_id
             AND b.side = prediction_markets.verdict
         )
       ORDER BY resolved_at ASC
       LIMIT ?`,
    )
      .bind(PER_TICK_LIMIT)
      .all<{ market_id: string; verdict: string }>();
    for (const row of missing.results ?? []) {
      const verdict = row.verdict === "yes" || row.verdict === "no" ? row.verdict : null;
      if (!verdict) continue;
      const bets = await env.DB.prepare(
        `SELECT user, side, SUM(shares) AS shares
         FROM prediction_bets
         WHERE market_id = ? AND side = ?
         GROUP BY user, side`,
      )
        .bind(row.market_id, verdict)
        .all<{ user: string; side: string; shares: number }>();
      let paid = 0;
      for (const bet of bets.results ?? []) {
        const inserted = await env.DB.prepare(
          `INSERT OR IGNORE INTO prediction_payouts
             (market_id, user, side, shares, payout_usdc, claimed, created_at)
           VALUES (?, ?, ?, ?, ?, 0, ?)`,
        )
          .bind(row.market_id, bet.user, bet.side, bet.shares, bet.shares, Date.now())
          .run();
        if ((inserted.meta?.changes ?? 0) === 1) paid += 1;
      }
      if (paid > 0) {
        console.log(
          `[betify-agent] backfilled payouts for ${row.market_id}: ${paid} winning bettor(s).`,
        );
      }
    }
  } catch (err) {
    console.log(
      `[betify-agent] payout backfill failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  console.log(
    `[betify-agent] tick: ${rows.length} market(s) due, ${settled} settled (YES/NO), ${cancelled} cancelled.`,
  );
}

// Minimal shape of the Cloudflare scheduled event — @cloudflare/workers-types
// is not installed, so we define only what the handler uses (nothing).
interface ScheduledEvent {
  cron: string;
  scheduledTime: number;
}

export default {
  async scheduled(_event: ScheduledEvent, env: Env): Promise<void> {
    // The runtime waits for the handler promise, so one await is the
    // whole tick — never run it twice.
    await runTick(env);
  },
};
