/**
 * betify-agent — the scheduled resolver agent for Betify.
 *
 * Runs on a Cloudflare Cron Trigger every 5 minutes. On each tick it
 * finds prediction markets whose end time passed 5+ minutes ago and are
 * still unresolved, runs the resolver agent on each one (3 Firecrawl
 * web searches across CNN / NYT / Reuters + a Kilo free-model judgment),
 * and saves the winner in D1. The app's "Recently ended" section reads
 * the verdict + saved run trace from the same table.
 *
 * This Worker does NOT settle anything on-chain: only the market
 * creator can sign resolveMarket, and their key lives in their browser.
 * The creator settles on-chain from the app later; this Worker only
 * decides and records the winner, on a fixed schedule, whether or not
 * anyone has the page open.
 *
 * Secrets: FIRECRAWL_API_KEY must be set on THIS Worker
 * (`wrangler secret put FIRECRAWL_API_KEY` from agent-cron/). Without
 * it every run fails to CANCEL (never guesses a winner). The key is
 * never logged.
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
  FIRECRAWL_API_KEY?: string;
}

// ---- Resolver types (same shape as lib/resolver.ts in the app) ----
type ResolverVerdict = "yes" | "no" | "cancel";

interface ResolverResult {
  verdict: ResolverVerdict;
  reason: string;
  sources: string[];
}

interface ResolverStep {
  kind: "agent" | "tool" | "result" | "verdict";
  text: string;
  tool?: string;
  query?: string;
  sources?: { title: string; url: string; snippet: string }[];
}

type SearchHit = { title: string; url: string; snippet: string };

const KILO_URL = "https://ai-gateway.kilo.ai/api/v1/chat/completions";
const KILO_MODEL = "kilo-auto/free";
const FIRECRAWL_URL = "https://api.firecrawl.dev/v2/search";

const SYSTEM_PROMPT =
  "You are the resolver for a YES/NO prediction market. A market has ended and you must decide its outcome from the web search results. " +
  "Reply YES if the sources clearly agree the event happened, NO if they clearly agree it did not happen. " +
  "Reply CANCEL if the sources disagree with each other, the result is contested or disputed, or there is no clear answer in the sources. " +
  "Never guess a winner — when in doubt, CANCEL. " +
  'Reply with JSON only, no other text: {"verdict": "yes"|"no"|"cancel", "reason": "<one short sentence>"}.\n\n' +
  "Three credible sources were searched (CNN, New York Times, Reuters). If only one source speaks and it is clear, that is enough for YES or NO.";

const FALLBACK: ResolverResult = {
  verdict: "cancel",
  reason: "Resolver could not verify the outcome.",
  sources: [],
};

const RESOLVE_DELAY_MS = 5 * 60 * 1000;
const PER_TICK_LIMIT = 5;
const RUN_TRACE_MAX_CHARS = 100_000;

function text(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function withTimeout(ms: number): { signal: AbortSignal; clear: () => void } {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  return { signal: c.signal, clear: () => clearTimeout(t) };
}

// One Firecrawl search, one credible domain. Returns [] on any failure.
async function searchOnce(
  query: string,
  domain: string,
  key: string,
): Promise<SearchHit[]> {
  const { signal, clear } = withTimeout(10_000);
  try {
    const res = await fetch(FIRECRAWL_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        query,
        limit: 5,
        sources: ["web"],
        includeDomains: [domain],
      }),
      signal,
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      data?: { web?: unknown[] } | unknown[];
    };
    const items = Array.isArray(data.data)
      ? data.data
      : Array.isArray(data.data?.web)
        ? data.data.web
        : [];
    return items
      .map((it) => {
        const o = it as Record<string, unknown>;
        return {
          title: text(o.title),
          url: text(o.url),
          snippet: text(o.description) || text(o.markdown),
        };
      })
      .filter((r) => r.url && r.title);
  } catch {
    return [];
  } finally {
    clear();
  }
}

// The resolver agent, ported from lib/resolver.ts in the app. Same
// prompts, same 3 searches, same step events — so the saved run_trace
// renders in the app's ResolverRun UI exactly like a browser run.
async function resolveMarketWithAI(
  question: string,
  firecrawlKey: string,
  onStep: (step: ResolverStep) => void,
): Promise<ResolverResult> {
  const emit = (step: ResolverStep) => {
    try {
      onStep(step);
    } catch {
      // A broken listener must never break the run.
    }
  };
  emit({
    kind: "agent",
    text: `I will check the outcome of: "${question}"`,
  });
  // Three searches, one credible domain each, sequential — Firecrawl
  // 429s on rapid parallel calls.
  const searches = [
    { query: question, domain: "cnn.com" },
    { query: `${question} result`, domain: "nytimes.com" },
    { query: `${question} official`, domain: "reuters.com" },
  ];
  const seen = new Set<string>();
  const hits: SearchHit[] = [];
  const perDomain: { domain: string; label: string; count: number }[] = [];
  for (const s of searches) {
    const label =
      s.domain === "cnn.com"
        ? "CNN"
        : s.domain === "nytimes.com"
          ? "NYT"
          : "Reuters";
    emit({
      kind: "tool",
      tool: "web_search",
      query: s.query,
      text: `Searching ${label} (${s.domain}) for "${s.query}"`,
    });
    const found = await searchOnce(s.query, s.domain, firecrawlKey);
    perDomain.push({ domain: s.domain, label, count: found.length });
    emit({
      kind: "result",
      tool: "web_search",
      query: s.query,
      text:
        found.length > 0
          ? `Found ${found.length} result${found.length === 1 ? "" : "s"} on ${label}`
          : `No results on ${label}`,
      sources: found.map((h) => ({
        title: h.title,
        url: h.url,
        snippet: h.snippet,
      })),
    });
    for (const h of found) {
      const key = h.url.toLowerCase().replace(/\/$/, "");
      if (seen.has(key)) continue;
      seen.add(key);
      hits.push(h);
    }
  }
  const sources = hits.map((h) => h.url);
  // Multi-step verification, as its own visible step: real counts from
  // the searches above — never invented agreement.
  const total = hits.length;
  emit({
    kind: "agent",
    text:
      total === 0
        ? "No sources found — nothing to verify against."
        : `Verifying: found ${total} result${total === 1 ? "" : "s"} across ${perDomain
            .map((d) => `${d.label} (${d.count})`)
            .join(", ")} — checking they agree on the outcome…`,
  });
  if (hits.length === 0) {
    emit({
      kind: "verdict",
      text: "Cancelled — Resolver could not verify the outcome.",
    });
    return FALLBACK;
  }

  const context = hits
    .slice(0, 12)
    .map(
      (h, i) =>
        `[${i + 1}] ${h.title}\n${h.snippet.slice(0, 400)}\nSource: ${h.url}`,
    )
    .join("\n\n");

  const { signal, clear } = withTimeout(60_000);
  const fail = (result: ResolverResult): ResolverResult => {
    emit({
      kind: "verdict",
      text: `Cancelled — ${result.reason}`,
    });
    return result;
  };
  emit({
    kind: "agent",
    text: "Weighing the evidence from the sources to declare the winner…",
  });
  try {
    const res = await fetch(KILO_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: KILO_MODEL,
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          {
            role: "user",
            content: `Market question: "${question}"\n\nSearch results:\n${context}\n\nDecide the outcome.`,
          },
        ],
        temperature: 0.2,
        max_tokens: 4000,
      }),
      signal,
    });
    if (!res.ok) return fail({ ...FALLBACK, sources });
    const data = (await res.json()) as {
      choices?: Array<{
        message?: { content?: string | null; reasoning?: string | null };
      }>;
    };
    // kilo-auto/free routes to reasoning models: the verdict may sit in
    // `reasoning` while `content` is empty (reasoning burns the budget).
    const raw =
      data.choices?.[0]?.message?.content ||
      data.choices?.[0]?.message?.reasoning ||
      null;
    if (!raw || typeof raw !== "string") return fail({ ...FALLBACK, sources });
    // Defensive parse: strip fences, then find the first JSON object.
    const cleaned = raw.replace(/```json|```/g, "").trim();
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (!match) return fail({ ...FALLBACK, sources });
    const parsed = JSON.parse(match[0]) as {
      verdict?: unknown;
      reason?: unknown;
    };
    if (
      parsed.verdict !== "yes" &&
      parsed.verdict !== "no" &&
      parsed.verdict !== "cancel"
    ) {
      return fail({ ...FALLBACK, sources });
    }
    const reason =
      typeof parsed.reason === "string" && parsed.reason.trim()
        ? parsed.reason.trim()
        : parsed.verdict === "cancel"
          ? "No clear outcome in the sources."
          : `Sources agree: ${parsed.verdict === "yes" ? "YES" : "NO"} won.`;
    emit({
      kind: "verdict",
      text:
        parsed.verdict === "yes"
          ? `YES won — ${reason}`
          : parsed.verdict === "no"
            ? `NO won — ${reason}`
            : `Cancelled — ${reason}`,
    });
    return { verdict: parsed.verdict, reason, sources };
  } catch {
    return fail({ ...FALLBACK, sources });
  } finally {
    clear();
  }
}

interface DueMarket {
  market_id: string;
  question: string;
  creator: string;
  expires_at: number;
}

async function runTick(env: Env): Promise<void> {
  const key = env.FIRECRAWL_API_KEY;
  if (!key) {
    console.log(
      "[betify-agent] FIRECRAWL_API_KEY is not set on this Worker — skipping tick (markets left unresolved).",
    );
    return;
  }
  // Only markets whose end time passed 5+ minutes ago: the outcome
  // needs time to land in the news first.
  const dueBefore = Date.now() - RESOLVE_DELAY_MS;
  let rows: DueMarket[];
  try {
    const res = await env.DB.prepare(
      `SELECT market_id, question, creator, expires_at
       FROM prediction_markets
       WHERE resolved = 0 AND status = 'live' AND expires_at <= ?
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
  // One at a time: Firecrawl 429s on rapid calls.
  for (const row of rows) {
    const steps: ResolverStep[] = [];
    let result: ResolverResult;
    try {
      result = await resolveMarketWithAI(row.question, key, (step) =>
        steps.push(step),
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
