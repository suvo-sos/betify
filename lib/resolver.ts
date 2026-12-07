"use client";

/**
 * Resolver — the AI judge that declares the winner of an expired
 * prediction market, automatically, with no human involved (so no
 * rigging).
 *
 * Suvo's design, rebuilt like the Verifier: a 10-step checklist, run
 * with tools, all visible as the agent works. The agent checks the
 * market ended, the criteria and source, MULTIPLE independent news
 * sources, the coin price AT the end time (for price markets), and
 * that the evidence is clear, uncontested, as of the end time, and
 * properly cited. EVERY applicable step must pass for a YES or NO
 * verdict; any failed step, conflicting evidence, or insufficient
 * evidence means CANCEL — everyone gets their money back.
 *
 * Architecture — ReAct (Reason + Act), the same pattern as the
 * Verifier: Thought → one tool call → Observation, bounded by a fixed
 * step plan. Tools: current_time (the real "now" against the market's
 * end time), web_search (Firecrawl, across CNN / NYT / Reuters / BBC
 * plus CoinDesk for crypto or Bloomberg otherwise), coin_price (the
 * coin's verified price at the market's end time, CoinGecko first,
 * Yahoo fallback — only for price-based markets). One judge call
 * evaluates all 10 checks against the evidence (not 10 separate model
 * calls — slow and flaky). Every check is emitted live as a visible
 * pass/fail row, then the verdict.
 *
 * Search goes through the server route /api/resolve/search (Firecrawl
 * key is a Worker secret, never in the browser). The coin price goes
 * through /api/coin-price (CoinGecko/Yahoo, keyless). The verdict
 * comes from the Kilo Gateway free model (`kilo-auto/free`, anonymous
 * — no key), same as the belief agent, the gatekeeper, and the
 * verifier. On any failure it fails to CANCEL — the resolver never
 * guesses a winner. A broken check (search down, judge unreachable)
 * is reported as an ERROR, distinct from a real CANCEL, so the caller
 * can retry instead of recording a false cancellation.
 *
 * Token budget: the free router serves reasoning models that spend
 * the whole completion budget thinking (reasoning_tokens) and get cut
 * off with finish_reason "length" before writing the verdict into
 * `content`. They need 4000 tokens to think AND answer, and up to
 * 60s to do it. If `content` is empty, the `reasoning` field is read
 * as a fallback — a verdict written there is still a verdict.
 */

import {
  detectPriceMarket,
  priceVerdict,
  type CoinPricePoint,
  type PriceMarket,
} from "@/lib/coin-price";

// Same-origin proxy (app/api/kilo/route.ts): the gateway sends no
// CORS headers, so a browser-side fetch to it is blocked outright.
const KILO_URL = "/api/kilo";
const KILO_MODEL = "kilo-auto/free";

/** Judge budget: reasoning models need room to think AND answer. */
const JUDGE_MAX_TOKENS = 4000;
/** A 4000-token reasoning call took ~30s in testing — 25s was too short. */
const JUDGE_TIMEOUT_MS = 60_000;

export type ResolverVerdict = "yes" | "no" | "cancel";

/** What the resolver needs: the market's question, its stored
 *  resolution data when available, and its end time. Criteria and
 *  source are optional — old on-chain markets were created before
 *  those fields existed, so the agent judges from the question alone
 *  when they are absent. */
export interface ResolveInput {
  question: string;
  criteria?: string;
  source?: string;
  expiresAtMs: number;
}

/** One item of the 10-step outcome checklist. */
export interface ResolveCheck {
  id: string;
  name: string;
  passed: boolean;
  reason: string;
  /** True when the check does not apply (price check on a non-price
   *  market) — it neither passes nor fails, and does not block YES/NO. */
  skipped?: boolean;
}

export interface ResolverResult {
  verdict: ResolverVerdict;
  reason: string;
  sources: string[];
  /** The 10-step checklist, in order. Present on a real verdict. */
  checks?: ResolveCheck[];
  /**
   * Set when the agent FAILED to check the market (search down, judge
   * unreachable / timed out / unreadable) — this is NOT a real CANCEL.
   * The verdict is still "cancel" (fail-closed, never guess a winner),
   * but the caller must NOT record it as a final cancellation: the
   * market stays unresolved and can be retried.
   */
  error?: string;
}

/**
 * One visible step of a resolver run — the user sees the whole run as a
 * chat thread: what the agent says, the tools it calls, the tool
 * responses (the actual sources), the 10 checks, and the final verdict.
 */
export interface ResolverStep {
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

export type ResolverStepCallback = (step: ResolverStep) => void;

/**
 * The 10-step outcome checklist. ALL applicable steps must pass for a
 * YES or NO verdict; ANY failing step (or conflicting / insufficient
 * evidence) means CANCEL. Order is fixed — the judge returns them in
 * this order and the UI renders them in this order.
 */
export const RESOLVE_CHECKS: { id: string; name: string }[] = [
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

type SearchHit = { title: string; url: string; snippet: string };

/**
 * current_time tool — the real current time against the market's end
 * time, so the agent can confirm the market ended (check 1) and judge
 * the outcome as of the end time (check 8) from a tool observation
 * instead of guessing what "now" is.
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

async function searchOnce(
  query: string,
  domain?: string,
): Promise<{ hits: SearchHit[]; errored: boolean }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch("/api/resolve/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(domain ? { query, domain } : { query }),
      signal: controller.signal,
    });
    if (!res.ok) return { hits: [], errored: true };
    const data = (await res.json()) as { results?: unknown[] };
    if (!Array.isArray(data.results)) return { hits: [], errored: true };
    return {
      hits: data.results
        .map((it) => {
          const o = it as Record<string, unknown>;
          return {
            title: typeof o.title === "string" ? o.title : "",
            url: typeof o.url === "string" ? o.url : "",
            snippet: typeof o.snippet === "string" ? o.snippet : "",
          };
        })
        .filter((r) => r.url && r.title),
      errored: false,
    };
  } catch {
    return { hits: [], errored: true };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * coin_price tool — the coin's verified price at the market's end
 * time, through the server route /api/coin-price (CoinGecko first,
 * Yahoo fallback). Only called for price-based markets.
 */
async function fetchPriceOnce(
  coinId: string,
  symbol: string,
  atMs: number,
): Promise<{ point: CoinPricePoint | null; errored: boolean }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(
      `/api/coin-price?coin=${encodeURIComponent(coinId)}&at=${atMs}`,
      { signal: controller.signal },
    );
    if (!res.ok) return { point: null, errored: true };
    const data = (await res.json()) as {
      ok?: unknown;
      priceUsd?: unknown;
      atMs?: unknown;
      source?: unknown;
    };
    if (
      data.ok !== true ||
      typeof data.priceUsd !== "number" ||
      !Number.isFinite(data.priceUsd) ||
      typeof data.atMs !== "number"
    ) {
      return { point: null, errored: true };
    }
    return {
      point: {
        coinId,
        symbol,
        priceUsd: data.priceUsd,
        atMs: data.atMs,
        requestedMs: atMs,
        source: data.source === "yahoo" ? "yahoo" : "coingecko",
      },
      errored: false,
    };
  } catch {
    return { point: null, errored: true };
  } finally {
    clearTimeout(timer);
  }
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
 * extra text around the JSON (the model sometimes adds a sentence
 * before or after it, or a brace inside a reason). Scans every balanced
 * JSON object and takes the first one that validates; then falls back
 * to collecting per-check objects and a verdict by regex.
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
    // The free router serves reasoning models: they think in a separate
    // `reasoning` field and can leave `content` empty (especially when
    // the token budget runs out mid-thought). Fall back to the reasoning
    // text — a verdict written there is still a verdict.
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

export async function resolveMarketWithAI(
  input: ResolveInput,
  onStep?: ResolverStepCallback,
): Promise<ResolverResult> {
  const emit = (step: ResolverStep) => {
    try {
      onStep?.(step);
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
   * CANCEL — the verdict stays "cancel" (fail-closed, never guess a
   * winner), but the caller must NOT record it as a final cancellation:
   * the market stays unresolved and can be retried.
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
    const { point, errored } = await fetchPriceOnce(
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
        "Price evidence: this market IS about a coin price, but the coin_price tool could not fetch the price at the end time" +
        (errored ? " (the price lookup failed)." : ".") +
        " Check 5 (coin price) FAILS — the outcome cannot be verified from price data.";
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
  // CoinDesk for a crypto/price market, Bloomberg otherwise — so the
  // agent picks the source that fits the market.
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
    const { hits: found, errored } = await searchOnce(s.query, s.domain);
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
      sources: found.map((h) => ({ title: h.title, url: h.url, snippet: h.snippet })),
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
  // cancellation, so the market can be retried.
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
      // verdict — the user watches the list fill in live.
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
