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

/** What the resolver needs: the market's question, its stored
 *  resolution data when available, and its end time. */
interface ResolveInput {
  question: string;
  criteria?: string;
  source?: string;
  expiresAtMs: number;
}

/** One item of the 10-step outcome checklist. */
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
  /** The 10-step checklist, in order. Present on a real verdict. */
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
  /** For "check" steps: the item does not apply (price check on a
   *  non-price market) — rendered neutrally, not as a pass or fail. */
  skipped?: boolean;
}

type SearchHit = { title: string; url: string; snippet: string };

const KILO_URL = "https://ai-gateway.kilo.ai/api/v1/chat/completions";
const KILO_MODEL = "kilo-auto/free";
const FIRECRAWL_URL = "https://api.firecrawl.dev/v2/search";

/** Judge budget: reasoning models need room to think AND answer. */
const JUDGE_MAX_TOKENS = 4000;
/** A 4000-token reasoning call took ~30s in testing — 25s was too short. */
const JUDGE_TIMEOUT_MS = 60_000;

/**
 * The 10-step outcome checklist — same list as lib/resolver.ts in the
 * app. ALL applicable steps must pass for a YES or NO verdict; ANY
 * failing step (or conflicting / insufficient evidence) means CANCEL.
 */
const RESOLVE_CHECKS: { id: string; name: string }[] = [
  { id: "ended", name: "Market has ended" },
  { id: "criteria", name: "Resolution criteria are clear" },
  { id: "source", name: "Resolution source is available" },
  { id: "sources-agree", name: "Multiple news sources agree" },
  { id: "price", name: "Coin price verified at the end time" },
  { id: "clear-outcome", name: "Outcome is clearly YES or NO" },
  { id: "no-conflict", name: "No conflicting evidence" },
  { id: "as-of-end", name: "Outcome decided by the end time" },
  { id: "no-rigging", name: "No manipulation" },
  { id: "justified", name: "Verdict is justified by cited sources" },
];

const SYSTEM_PROMPT =
  "You are the Resolver Judge for a prediction market app called Betify.\n\n" +
  "WHAT A PREDICTION MARKET IS:\n" +
  "People bet YES or NO on whether a clearly defined event will happen by a set time. Each market has a question, an end time, resolution criteria (what exactly makes the outcome YES), and a resolution source (the public source whose report decides the outcome). When the market ends, the outcome must be decided from evidence — and the winners get paid. Your word decides who wins.\n\n" +
  "YOUR JOB:\n" +
  "You are the judge. A market has ended and you must declare its winner — YES, NO, or CANCEL — from the evidence your tools gathered. No human is involved, so nobody can rig the result: you decide only from public sources and verified data. If you declare a winner the evidence does not support, people lose money unfairly. If you cancel a market the evidence clearly settles, winners do not get paid. Be strict, but be fair.\n\n" +
  "HOW RESOLUTION WORKS:\n" +
  "You run a 10-step checklist. You have three tools: current_time (the real current time against the market's end time), web_search (news from multiple independent sources), and coin_price (the coin's verified price at the market's end time, for price markets). Use your tools for evidence — never guess, never answer from memory alone. Check each step against the evidence you gathered. EVERY applicable step must pass for you to declare YES or NO. If ANY step fails, or the evidence conflicts, or the evidence is insufficient, you declare CANCEL. When in doubt, CANCEL. A price market is decided FIRST by the verified end-time price: if the price evidence and the news evidence disagree, that is conflicting evidence — CANCEL.\n\n" +
  "THE 10 CHECKS (evaluate each one, in order):\n" +
  "1. ended — Market has ended: the current time (from the current_time tool) is past the market's end time.\n" +
  "2. criteria — Resolution criteria are clear: the stored criteria can be judged, so two strangers would agree on the outcome. If no criteria were stored, judge from the question alone and say so.\n" +
  "3. source — Resolution source is available: the named source can be checked for the outcome. If no source was stored, judge from the news sources and say so.\n" +
  "4. sources-agree — Multiple news sources agree: the outcome is confirmed by MULTIPLE independent news sources, not just one. One lone source is not enough when several were searched.\n" +
  "5. price — Coin price verified at the end time: ONLY for a market about a coin price. The coin_price tool fetched the coin's price at the market's end time — the price is there and it is close to the end time. If the market is NOT about a coin price, mark this check skipped: {\"id\": \"price\", \"passed\": true, \"skipped\": true, \"reason\": \"Not a price market.\"}. If the market IS about a price and the price could not be fetched, FAIL this check.\n" +
  "6. clear-outcome — Outcome is clearly YES or NO: the evidence points to one side, not both. For a price market, compare the verified end-time price with the threshold in the question or criteria.\n" +
  "7. no-conflict — No conflicting evidence: the sources do not disagree with each other. If they do — including a price that says one thing and news that says another — the verdict is CANCEL.\n" +
  "8. as-of-end — Outcome decided by the end time: what happened BEFORE the end time decides it, not what happened after. Ignore anything that happened after the end time.\n" +
  "9. no-rigging — No manipulation: the outcome comes from public sources and verified data, independent of the market creator. Nothing in the evidence suggests the result was staged or rigged.\n" +
  "10. justified — Verdict is justified by cited sources: every claim behind the verdict is backed by a source in the evidence (news results or the verified price). Do not declare a winner on a claim with no source behind it.\n\n" +
  "If the searches found no evidence about the outcome, fail checks 4 (sources agree), 6 (clear outcome), 7 (no conflict) and 10 (justified) — a winner cannot be declared with no evidence.\n\n" +
  'Reply with JSON only, no other text: {"checks": [{"id": "ended", "passed": true, "reason": "<one short sentence>"}, {"id": "criteria", "passed": true, "reason": "<one short sentence>"}, ... all 10 checks in order (use "skipped": true on the price check when the market is not about a coin price) ...], "verdict": "yes"|"no"|"cancel", "reason": "<one short sentence summarising the verdict>"}. "verdict" is "yes" or "no" ONLY when every applicable check passed; otherwise "cancel".';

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

// One Firecrawl search, one credible domain. `errored` distinguishes a
// failed search (rate limit, outage) from a search that ran but found
// nothing — the caller must not treat a broken search as "no evidence".
async function searchOnce(
  query: string,
  domain: string,
  key: string,
): Promise<{ hits: SearchHit[]; errored: boolean }> {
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
    if (!res.ok) return { hits: [], errored: true };
    const data = (await res.json()) as {
      data?: { web?: unknown[] } | unknown[];
    };
    const items = Array.isArray(data.data)
      ? data.data
      : Array.isArray(data.data?.web)
        ? data.data.web
        : [];
    return {
      hits: items
        .map((it) => {
          const o = it as Record<string, unknown>;
          return {
            title: text(o.title),
            url: text(o.url),
            snippet: text(o.description) || text(o.markdown),
          };
        })
        .filter((r) => r.url && r.title),
      errored: false,
    };
  } catch {
    return { hits: [], errored: true };
  } finally {
    clear();
  }
}

// ---- coin_price tool (mirrors lib/coin-price.ts in the app; a Worker
// cannot import from the app, so the logic lives here too) ----

interface CoinPricePoint {
  coinId: string;
  symbol: string;
  priceUsd: number;
  atMs: number;
  requestedMs: number;
  source: "coingecko" | "yahoo";
}

interface PriceMarket {
  coinId: string;
  symbol: string;
  thresholdUsd: number;
  direction: "above" | "below";
}

const COINS: { id: string; symbol: string; names: string[] }[] = [
  { id: "bitcoin", symbol: "BTC", names: ["bitcoin", "btc"] },
  { id: "ethereum", symbol: "ETH", names: ["ethereum", "eth", "ether"] },
  { id: "solana", symbol: "SOL", names: ["solana", "sol"] },
  { id: "dogecoin", symbol: "DOGE", names: ["dogecoin", "doge"] },
  { id: "xrp", symbol: "XRP", names: ["xrp", "ripple"] },
  { id: "cardano", symbol: "ADA", names: ["cardano", "ada"] },
  { id: "chainlink", symbol: "LINK", names: ["chainlink", "link"] },
  { id: "avalanche-2", symbol: "AVAX", names: ["avalanche", "avax"] },
  { id: "polkadot", symbol: "DOT", names: ["polkadot", "dot"] },
  { id: "litecoin", symbol: "LTC", names: ["litecoin", "ltc"] },
];

/** A price point is only trusted if it is close to the requested time. */
const MAX_POINT_AGE_MS = 2 * 60 * 60 * 1000;

function detectPriceMarket(
  question: string,
  criteria?: string,
): PriceMarket | null {
  const full = `${question} ${criteria ?? ""}`;
  const lower = full.toLowerCase();
  const coin = COINS.find((c) =>
    c.names.some((n) => new RegExp(`\\b${n}\\b`, "i").test(lower)),
  );
  if (!coin) return null;
  const dollar = full.match(/\$\s*(\d[\d,]*\.?\d*)/);
  let threshold: number | null = null;
  if (dollar) {
    threshold = Number(dollar[1].replace(/,/g, ""));
  } else {
    const bare = lower.match(
      /(?:above|over|below|under|exceeds?|greater than|less than)\s*\$?\s*(\d[\d,]*\.?\d*)/,
    );
    if (bare) threshold = Number(bare[1].replace(/,/g, ""));
  }
  if (threshold === null || !Number.isFinite(threshold) || threshold <= 0) {
    return null;
  }
  const isAbove =
    /\b(above|over|exceeds?|greater than|higher than|more than)\b/i.test(lower) ||
    />/.test(full);
  const isBelow =
    /\b(below|under|less than|lower than)\b/i.test(lower) || /</.test(full);
  if (!isAbove && !isBelow) return null;
  return {
    coinId: coin.id,
    symbol: coin.symbol,
    thresholdUsd: threshold,
    direction: isAbove ? "above" : "below",
  };
}

function priceVerdict(
  price: CoinPricePoint,
  market: PriceMarket,
): "yes" | "no" {
  const ok =
    market.direction === "above"
      ? price.priceUsd > market.thresholdUsd
      : price.priceUsd < market.thresholdUsd;
  return ok ? "yes" : "no";
}

async function coingeckoPriceAt(
  coinId: string,
  symbol: string,
  atMs: number,
): Promise<CoinPricePoint | null> {
  const from = Math.floor((atMs - 3600_000) / 1000);
  const to = Math.floor((atMs + 3600_000) / 1000);
  const { signal, clear } = withTimeout(15_000);
  try {
    const res = await fetch(
      `https://api.coingecko.com/api/v3/coins/${encodeURIComponent(coinId)}/market_chart/range?vs_currency=usd&from=${from}&to=${to}`,
      { signal },
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { prices?: unknown };
    const prices = Array.isArray(data.prices) ? data.prices : [];
    let best: { t: number; p: number } | null = null;
    for (const pt of prices) {
      if (!Array.isArray(pt) || pt.length < 2) continue;
      const t = Number(pt[0]);
      const p = Number(pt[1]);
      if (!Number.isFinite(t) || !Number.isFinite(p) || p <= 0) continue;
      if (!best || Math.abs(t - atMs) < Math.abs(best.t - atMs)) {
        best = { t, p };
      }
    }
    if (!best || Math.abs(best.t - atMs) > MAX_POINT_AGE_MS) return null;
    return {
      coinId,
      symbol,
      priceUsd: best.p,
      atMs: best.t,
      requestedMs: atMs,
      source: "coingecko",
    };
  } catch {
    return null;
  } finally {
    clear();
  }
}

async function yahooPriceAt(
  coinId: string,
  symbol: string,
  atMs: number,
): Promise<CoinPricePoint | null> {
  const from = Math.floor((atMs - 3600_000) / 1000);
  const to = Math.floor((atMs + 3600_000) / 1000);
  const { signal, clear } = withTimeout(15_000);
  try {
    const res = await fetch(
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}-USD?period1=${from}&period2=${to}&interval=15m&includePrePost=false`,
      { signal, headers: { "User-Agent": "Mozilla/5.0" } },
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      chart?: {
        result?: Array<{
          timestamp?: number[];
          indicators?: { quote?: Array<{ close?: (number | null)[] }> };
        }>;
      };
    };
    const result = data.chart?.result?.[0];
    const stamps = result?.timestamp ?? [];
    const closes = result?.indicators?.quote?.[0]?.close ?? [];
    let best: { t: number; p: number } | null = null;
    for (let i = 0; i < stamps.length; i++) {
      const t = stamps[i] * 1000;
      const p = closes[i];
      if (typeof p !== "number" || !Number.isFinite(p) || p <= 0) continue;
      if (!best || Math.abs(t - atMs) < Math.abs(best.t - atMs)) {
        best = { t, p };
      }
    }
    if (!best || Math.abs(best.t - atMs) > MAX_POINT_AGE_MS) return null;
    return {
      coinId,
      symbol,
      priceUsd: best.p,
      atMs: best.t,
      requestedMs: atMs,
      source: "yahoo",
    };
  } catch {
    return null;
  } finally {
    clear();
  }
}

async function fetchCoinPriceAtTime(
  coinId: string,
  symbol: string,
  atMs: number,
): Promise<CoinPricePoint | null> {
  const fromGecko = await coingeckoPriceAt(coinId, symbol, atMs);
  if (fromGecko) return fromGecko;
  return yahooPriceAt(coinId, symbol, atMs);
}

/**
 * current_time tool — the real current time against the market's end
 * time, so checks 1 (ended) and 8 (as of end) are judged from a tool
 * observation, never from the model's memory.
 */
function currentTimeTool(expiresAtMs: number): {
  nowMs: number;
  nowUtc: string;
  endUtc: string;
  ended: boolean;
  minutesSinceEnd: number;
} {
  const nowMs = Date.now();
  return {
    nowMs,
    nowUtc: new Date(nowMs).toUTCString(),
    endUtc: new Date(expiresAtMs).toUTCString(),
    ended: nowMs > expiresAtMs,
    minutesSinceEnd: Math.max(0, Math.round((nowMs - expiresAtMs) / 60000)),
  };
}

/** Find every complete JSON object in a text (balanced-brace scan). */
function balancedJsonObjects(text: string): string[] {
  const objects: string[] = [];
  let i = 0;
  while (i < text.length) {
    const start = text.indexOf("{", i);
    if (start === -1) break;
    let depth = 0;
    let inString = false;
    let escaped = false;
    let end = -1;
    for (let j = start; j < text.length; j++) {
      const ch = text[j];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
      } else if (ch === '"') {
        inString = true;
      } else if (ch === "{") {
        depth++;
      } else if (ch === "}") {
        depth--;
        if (depth === 0) {
          end = j;
          break;
        }
      }
    }
    if (end === -1) break;
    objects.push(text.slice(start, end + 1));
    i = end + 1;
  }
  return objects;
}

function cleanReason(v: unknown, fallback: string): string {
  return typeof v === "string" && v.trim() ? v.trim() : fallback;
}

/**
 * Build the canonical 10-check array from a judge's `checks` value.
 * Missing entries fail closed ("Judge did not report this check").
 * Returns null when there is no usable checks array at all.
 */
function buildChecks(rawChecks: unknown): ResolveCheck[] | null {
  if (!Array.isArray(rawChecks)) return null;
  return RESOLVE_CHECKS.map((def) => {
    const entry = rawChecks.find(
      (c): c is Record<string, unknown> =>
        typeof c === "object" &&
        c !== null &&
        (c as { id?: unknown }).id === def.id,
    );
    if (entry && typeof entry.passed === "boolean") {
      const skipped = entry.skipped === true;
      return {
        id: def.id,
        name: def.name,
        passed: skipped ? true : entry.passed,
        reason: cleanReason(
          entry.reason,
          skipped ? "Not applicable." : entry.passed ? "Passed." : "Failed.",
        ),
        ...(skipped ? { skipped: true as const } : {}),
      };
    }
    return {
      id: def.id,
      name: def.name,
      passed: false,
      reason: "Judge did not report this check.",
    };
  });
}

/**
 * Pull { verdict, reason, checks } out of a judge reply that may carry
 * extra text around the JSON. Scans every balanced JSON object and
 * takes the first one that validates; then falls back to collecting
 * per-check objects and a verdict by regex.
 */
function extractVerdict(raw: string): {
  verdict: ResolverVerdict;
  reason: string;
  checks: ResolveCheck[];
} | null {
  const cleaned = raw.replace(/```json|```/g, "").trim();
  for (const objText of balancedJsonObjects(cleaned)) {
    try {
      const parsed = JSON.parse(objText) as {
        verdict?: unknown;
        reason?: unknown;
        checks?: unknown;
      };
      if (
        parsed.verdict !== "yes" &&
        parsed.verdict !== "no" &&
        parsed.verdict !== "cancel"
      ) {
        continue;
      }
      const checks = buildChecks(parsed.checks);
      if (!checks) continue;
      return {
        verdict: parsed.verdict,
        reason: cleanReason(
          parsed.reason,
          parsed.verdict === "cancel"
            ? "No clear outcome in the sources."
            : `Sources agree: ${parsed.verdict === "yes" ? "YES" : "NO"} won.`,
        ),
        checks,
      };
    } catch {
      // Not valid JSON — try the next object.
    }
  }
  // Fallback: collect every balanced object that looks like a check
  // ({id, passed, reason[, skipped]}) and take the verdict by regex.
  const found = new Map<string, { passed: boolean; reason: string; skipped?: boolean }>();
  for (const objText of balancedJsonObjects(cleaned)) {
    try {
      const parsed = JSON.parse(objText) as Record<string, unknown>;
      if (
        typeof parsed.id === "string" &&
        typeof parsed.passed === "boolean"
      ) {
        found.set(parsed.id, {
          passed: parsed.passed,
          reason: cleanReason(parsed.reason, parsed.passed ? "Passed." : "Failed."),
          ...(parsed.skipped === true ? { skipped: true as const } : {}),
        });
      }
    } catch {
      // Not a check object — ignore.
    }
  }
  if (found.size !== RESOLVE_CHECKS.length) return null;
  const verdictMatch = cleaned.match(/"verdict"\s*:\s*"(yes|no|cancel)"/);
  if (!verdictMatch) return null;
  const verdict = verdictMatch[1] as ResolverVerdict;
  const afterVerdict = cleaned.slice(
    (verdictMatch.index ?? 0) + verdictMatch[0].length,
  );
  const reasonMatch = afterVerdict.match(/"reason"\s*:\s*"((?:[^"\\]|\\.)*)"/);
  const reason = reasonMatch
    ? reasonMatch[1].replace(/\\"/g, '"').replace(/\\\\/g, "\\").trim()
    : verdict === "cancel"
      ? "No clear outcome in the sources."
      : `Sources agree: ${verdict === "yes" ? "YES" : "NO"} won.`;
  const checks = RESOLVE_CHECKS.map((def) => {
    const f = found.get(def.id)!;
    return {
      id: def.id,
      name: def.name,
      passed: f.skipped ? true : f.passed,
      reason: f.reason,
      ...(f.skipped ? { skipped: true as const } : {}),
    };
  });
  return { verdict, reason, checks };
}

/**
 * One call to the Kilo judge. Returns the verdict with its 10 checks,
 * or a SPECIFIC error reason — never a generic fallback. Callers retry
 * once on a transient error before giving up.
 */
async function callJudgeOnce(args: {
  question: string;
  criteria: string;
  source: string;
  timingText: string;
  priceText: string;
  context: string;
}): Promise<
  | { ok: true; verdict: ResolverVerdict; reason: string; checks: ResolveCheck[] }
  | { ok: false; error: string }
> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), JUDGE_TIMEOUT_MS);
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
            content:
              `Market question: "${args.question}"\n` +
              `Resolution criteria: "${args.criteria}"\n` +
              `Resolution source: "${args.source}"\n\n` +
              `${args.timingText}\n\n` +
              `${args.priceText}\n\n` +
              `Search results:\n${args.context}\n\n` +
              "Run the 10 checks in order and reply with the JSON verdict.",
          },
        ],
        temperature: 0.2,
        max_tokens: JUDGE_MAX_TOKENS,
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      return {
        ok: false,
        error:
          res.status === 429
            ? "Kilo judge is rate-limited (429) — try again in a moment"
            : `Kilo judge returned ${res.status} — try again in a moment`,
      };
    }
    let data: unknown;
    try {
      data = await res.json();
    } catch {
      return { ok: false, error: "Kilo judge returned an unreadable response — try again" };
    }
    const message = (
      data as { choices?: Array<{ message?: { content?: string | null; reasoning?: string | null } }> }
    ).choices?.[0]?.message;
    const raw = message?.content;
    const text =
      raw && typeof raw === "string" && raw.trim()
        ? raw
        : typeof message?.reasoning === "string" && message.reasoning.trim()
          ? message.reasoning
          : null;
    if (!text) {
      return { ok: false, error: "Kilo judge returned no answer — try again" };
    }
    const verdict = extractVerdict(text);
    if (!verdict) {
      return { ok: false, error: "Kilo judge's answer was not readable — try again" };
    }
    return { ok: true, ...verdict };
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") {
      return { ok: false, error: "Kilo judge timed out (60s) — try again" };
    }
    return {
      ok: false,
      error: "Kilo judge could not be reached — check your connection and try again",
    };
  } finally {
    clearTimeout(timer);
  }
}

// The resolver agent, ported from lib/resolver.ts in the app — the
// same 10-step checklist, tools, and judge, so the saved run_trace
// renders in the app's ResolverRun UI exactly like a browser run.
async function resolveMarketWithAI(
  input: ResolveInput,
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
  const question = input.question;
  const criteria = input.criteria?.trim() || "Not stored — judge from the question.";
  const source = input.source?.trim() || "Not stored — judge from the news sources.";
  let sources: string[] = [];
  /**
   * The check itself broke (search down, judge unreachable / timed out
   * / unreadable). Emitted and returned as an ERROR, never as a real
   * CANCEL — the verdict stays "cancel" (fail-closed), but runTick must
   * NOT record it: the market stays unresolved and retries next tick.
   */
  const failCheck = (reason: string): ResolverResult => {
    emit({ kind: "verdict", text: `Could not check — ${reason}` });
    return { verdict: "cancel", reason, sources, error: reason };
  };
  const fail = (result: ResolverResult): ResolverResult => {
    emit({
      kind: "verdict",
      text:
        result.verdict === "yes"
          ? `YES won — ${result.reason}`
          : result.verdict === "no"
            ? `NO won — ${result.reason}`
            : `Cancelled — ${result.reason}`,
    });
    return result;
  };

  emit({
    kind: "agent",
    text: `I'll declare the winner with a 10-step check: "${question}"`,
  });

  // Tool 1 — current_time: the real "now" against the market's end
  // time, so checks 1 (ended) and 8 (as of end) are judged from a tool
  // observation, never from the model's memory.
  const timing = currentTimeTool(input.expiresAtMs);
  const timingText =
    "Timing (from the current_time tool — this is the real current time, use it, do not guess):\n" +
    `- Right now: ${timing.nowUtc}\n` +
    `- Market ended: ${timing.endUtc} — ended: ${timing.ended ? "yes" : "no"}\n` +
    `- Minutes since the market ended: ${timing.minutesSinceEnd}`;
  emit({
    kind: "tool",
    tool: "current_time",
    text: "Checking the current time against the market's end time",
  });
  emit({
    kind: "agent",
    text: timing.ended
      ? `This market ended ${timing.endUtc} — ${timing.minutesSinceEnd} minutes ago. Judging the outcome as of the end time.`
      : `This market ends ${timing.endUtc} — it has not ended yet.`,
  });

  // Tool 2 — coin_price (price markets only): the coin's verified
  // price AT the end time, so the outcome is decided by real data,
  // not by a headline's number.
  const priceMarket: PriceMarket | null = detectPriceMarket(
    question,
    input.criteria,
  );
  let pricePoint: CoinPricePoint | null = null;
  let priceText =
    "Price evidence: this market is not about a coin price — check 5 (coin price) does not apply; mark it skipped.";
  let priceOutcome: "yes" | "no" | null = null;
  if (priceMarket) {
    const dirWord = priceMarket.direction === "above" ? "above" : "below";
    emit({
      kind: "tool",
      tool: "coin_price",
      query: `${priceMarket.symbol} at ${new Date(input.expiresAtMs).toUTCString()}`,
      text: `Fetching ${priceMarket.symbol} price at the market's end time`,
    });
    const point = await fetchCoinPriceAtTime(
      priceMarket.coinId,
      priceMarket.symbol,
      input.expiresAtMs,
    );
    if (point) {
      pricePoint = point;
      priceOutcome = priceVerdict(point, priceMarket);
      priceText =
        "Price evidence (from the coin_price tool — verified data, use it as the primary evidence for a price market):\n" +
        `- ${priceMarket.symbol} price at the market's end time: $${point.priceUsd.toLocaleString("en-US", { maximumFractionDigits: 2 })} (source: ${point.source === "yahoo" ? "Yahoo Finance" : "CoinGecko"}, price point at ${new Date(point.atMs).toUTCString()})\n` +
        `- Threshold: $${priceMarket.thresholdUsd.toLocaleString("en-US")} — direction: ${dirWord}\n` +
        `- So the price evidence says: ${priceOutcome === "yes" ? "YES" : "NO"}`;
      emit({
        kind: "result",
        tool: "coin_price",
        query: `${priceMarket.symbol} at ${new Date(input.expiresAtMs).toUTCString()}`,
        text: `${priceMarket.symbol} was $${point.priceUsd.toLocaleString("en-US", { maximumFractionDigits: 2 })} at the end time (threshold $${priceMarket.thresholdUsd.toLocaleString("en-US")}, ${dirWord}) — price says ${priceOutcome === "yes" ? "YES" : "NO"}.`,
        sources: [],
      });
    } else {
      priceText =
        "Price evidence: this market IS about a coin price, but the coin_price tool could not fetch the price at the end time. Check 5 (coin price) FAILS — the outcome cannot be verified from price data.";
      emit({
        kind: "result",
        tool: "coin_price",
        query: `${priceMarket.symbol} at ${new Date(input.expiresAtMs).toUTCString()}`,
        text: `Could not fetch the ${priceMarket.symbol} price at the end time — the price check cannot pass.`,
        sources: [],
      });
    }
  }

  // Tool 3 — web_search: five searches across independent sources,
  // sequential — Firecrawl 429s on rapid parallel calls. The core four
  // (CNN, NYT, Reuters, BBC) always run; the fifth is topical —
  // CoinDesk for a crypto/price market, Bloomberg otherwise.
  const searches: { query: string; domain: string; label: string }[] = [
    { query: question, domain: "cnn.com", label: "CNN" },
    { query: `${question} result`, domain: "nytimes.com", label: "NYT" },
    { query: `${question} official`, domain: "reuters.com", label: "Reuters" },
    { query: question, domain: "bbc.com", label: "BBC" },
    priceMarket
      ? {
          query: `${question} ${source}`,
          domain: "coindesk.com",
          label: "CoinDesk",
        }
      : {
          query: `${question} ${source}`,
          domain: "bloomberg.com",
          label: "Bloomberg",
        },
  ];
  const seen = new Set<string>();
  const hits: SearchHit[] = [];
  const perSearch: { label: string; count: number }[] = [];
  let searchErrors = 0;
  for (const s of searches) {
    emit({
      kind: "tool",
      tool: "web_search",
      query: s.query,
      text: `Searching ${s.label} (${s.domain}) for "${s.query}"`,
    });
    const { hits: found, errored } = await searchOnce(s.query, s.domain, firecrawlKey);
    if (errored) searchErrors++;
    perSearch.push({ label: s.label, count: found.length });
    emit({
      kind: "result",
      tool: "web_search",
      query: s.query,
      text:
        found.length > 0
          ? `Found ${found.length} result${found.length === 1 ? "" : "s"} on ${s.label}`
          : errored
            ? `Search failed on ${s.label}`
            : `No results on ${s.label}`,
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
  sources = hits.map((h) => h.url);
  // If every search itself failed (rate limit, outage), that is a
  // broken check, not a verdict — fail as an error, never as a real
  // cancellation, so the market can be retried next tick.
  if (searchErrors === searches.length) {
    return failCheck("Web search is unavailable right now — try again.");
  }

  const total = hits.length;
  const distinctDomains = new Set(
    hits.map((h) => {
      try {
        return new URL(h.url).hostname.replace(/^www\./, "");
      } catch {
        return "";
      }
    }),
  ).size;
  emit({
    kind: "agent",
    text:
      total === 0
        ? "No sources found — running the 10 checks anyway; the evidence checks cannot pass without sources."
        : `Verifying: found ${total} result${total === 1 ? "" : "s"} from ${distinctDomains} independent source${distinctDomains === 1 ? "" : "s"} across ${perSearch
            .map((d) => `${d.label} (${d.count})`)
            .join(", ")} — running the 10-step check…`,
  });

  const context =
    hits.length === 0
      ? "No search results were found. There is no web evidence for the outcome — checks 4 (sources agree), 6 (clear outcome), 7 (no conflict) and 10 (justified) cannot pass."
      : hits
          .slice(0, 12)
          .map(
            (h, i) =>
              `[${i + 1}] ${h.title}\n${h.snippet.slice(0, 400)}\nSource: ${h.url}`,
          )
          .join("\n\n");

  emit({
    kind: "agent",
    text: "Weighing the evidence against all 10 checks…",
  });
  // The judge is the flaky step (free anonymous model: 429s, slow
  // replies, non-JSON answers). Retry it ONCE on a transient failure
  // before giving up — and report the exact failure, so a market with
  // real evidence gets a real verdict instead of a generic error.
  let lastError = "Kilo judge could not be reached — try again";
  for (let attempt = 1; attempt <= 2; attempt++) {
    const judged = await callJudgeOnce({
      question,
      criteria,
      source,
      timingText,
      priceText,
      context,
    });
    if (judged.ok) {
      // Code-level guards: the judge must not pass a check the
      // evidence cannot support.
      const checks = judged.checks.map((c) => ({ ...c }));
      const forceFail = (id: string, reason: string) => {
        const c = checks.find((x) => x.id === id);
        if (c && !c.skipped) {
          c.passed = false;
          c.reason = reason;
        }
      };
      // Timing facts come from the current_time tool.
      if (!timing.ended) {
        forceFail("ended", "The market has not ended yet.");
      }
      // No web evidence: the evidence checks cannot pass.
      if (hits.length === 0) {
        forceFail("sources-agree", "No web evidence found for the outcome.");
        forceFail("clear-outcome", "No web evidence found for the outcome.");
        forceFail("no-conflict", "No web evidence found for the outcome.");
        forceFail("justified", "No web evidence found for the outcome.");
      }
      // Price evidence is the ground truth for a price market: if the
      // price was fetched and the judge's verdict contradicts it, the
      // evidence conflicts — CANCEL, never guess.
      if (priceMarket && pricePoint && priceOutcome) {
        if (judged.verdict !== "cancel" && judged.verdict !== priceOutcome) {
          forceFail(
            "no-conflict",
            `Price evidence says ${priceOutcome === "yes" ? "YES" : "NO"} but the news evidence says ${judged.verdict === "yes" ? "YES" : "NO"} — conflicting evidence.`,
          );
        }
      } else if (priceMarket && !pricePoint) {
        forceFail("price", "Could not fetch the coin price at the end time.");
      }
      // YES/NO only when every applicable (non-skipped) check passed
      // AND the judge said so. Anything else is CANCEL.
      const allPassed = checks.every((c) => c.skipped || c.passed);
      let verdict: ResolverVerdict = "cancel";
      let reason = judged.reason;
      if (judged.verdict !== "cancel" && allPassed) {
        verdict = judged.verdict;
      } else if (judged.verdict !== "cancel") {
        const firstFailed = checks.find((c) => !c.skipped && !c.passed);
        reason = firstFailed
          ? `Check failed: ${firstFailed.name} — ${firstFailed.reason}`
          : "One or more checks failed — cancelling.";
      }
      const result: ResolverResult = { verdict, reason, sources, checks };
      // Emit the checklist, one visible step per check, then the
      // verdict — the saved run_trace shows the list exactly like a
      // browser run.
      for (const c of checks) {
        emit({
          kind: "check",
          text: `${c.name} — ${c.reason}`,
          passed: c.passed,
          ...(c.skipped ? { skipped: true as const } : {}),
        });
      }
      return fail(result);
    }
    lastError = judged.error;
    if (attempt === 1) {
      emit({
        kind: "agent",
        text: `Judge call failed (${judged.error}) — retrying once…`,
      });
    }
  }
  return failCheck(lastError);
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
      `SELECT market_id, question, creator, expires_at, resolution_criteria, resolution_source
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
      result = await resolveMarketWithAI(
        {
          question: row.question,
          criteria: row.resolution_criteria ?? undefined,
          source: row.resolution_source ?? undefined,
          expiresAtMs: row.expires_at,
        },
        key,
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
