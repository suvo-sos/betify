"use client";

/**
 * Verifier — the AI agent whose ONLY job is to check a proposed
 * prediction market before it can be created.
 *
 * Suvo's design: the user enters a question, a start time and an end
 * time, resolution criteria and a resolution source. The Verify button
 * runs this agent. It explains what a prediction market is, what its
 * job is, and how verification works — then it runs a 10-step
 * checklist using its tools. EVERY step must pass for the market to
 * be allowed; ANY step failing means REJECT and creating STOPS. If
 * the agent allows, the user sees a Create Button; the market is only
 * listed as Upcoming when the user taps it.
 *
 * Architecture — ReAct (Reason + Act), the standard multi-tool agent
 * loop: Thought → one tool call → Observation, repeated until the
 * model has enough evidence to judge, bounded by a fixed step plan.
 * Tools: web_search (Firecrawl via /api/resolve/search) and
 * current_time (the real current time against the market's start and
 * end times). The agent reasons over fresh tool evidence instead of
 * guessing from memory, and every step — including each of the 10
 * checks — is emitted live so the user can watch the checklist fill
 * in. One judge call evaluates all 10 checks against the evidence
 * (not 10 separate model calls — slow and flaky).
 *
 * Judge: Kilo Gateway free model (`kilo-auto/free`, anonymous — no
 * key), same as the gatekeeper and resolver. Fails CLOSED: any error,
 * no sources, or unclear evidence → rejected. Verification needs NO
 * SOL — it is an AI check plus a DB write, never a chain transaction.
 *
 * Token budget: the free router serves reasoning models that spend
 * the whole completion budget thinking (reasoning_tokens) and get cut
 * off with finish_reason "length" before writing the verdict into
 * `content`. They need 4000 tokens to think AND answer, and up to
 * 60s to do it. If `content` is empty, the `reasoning` field is read
 * as a fallback — a verdict written there is still a verdict.
 */

import type { ResolverStep, ResolverStepCallback } from "@/lib/resolver";

const KILO_URL = "https://ai-gateway.kilo.ai/api/v1/chat/completions";
const KILO_MODEL = "kilo-auto/free";

/** Judge budget: reasoning models need room to think AND answer. */
const JUDGE_MAX_TOKENS = 4000;
/** A 4000-token reasoning call took ~30s in testing — 25s was too short. */
const JUDGE_TIMEOUT_MS = 60_000;

export interface VerifyInput {
  question: string;
  criteria: string;
  source: string;
  startAtMs: number;
  endAtMs: number;
}

/** One item of the 10-step verification checklist. */
export interface VerifyCheck {
  id: string;
  name: string;
  passed: boolean;
  reason: string;
}

export interface VerifyResult {
  approved: boolean;
  reason: string;
  sources: string[];
  /** The 10-step checklist, in order. Present on a real verdict. */
  checks?: VerifyCheck[];
  /**
   * Set when the agent FAILED to check the market (judge call failed,
   * timed out, or its answer could not be read) — this is NOT a
   * rejection. An error must never look like "not eligible": the UI
   * shows it as "could not check — try again" and the market is NOT
   * recorded as rejected in D1.
   */
  error?: string;
}

type SearchHit = { title: string; url: string; snippet: string };

/**
 * The 10-step verification checklist. ALL must pass for the agent to
 * allow the market; ANY failing step means REJECT and creating stops.
 * Order is fixed — the judge returns them in this order and the UI
 * renders them in this order.
 */
export const VERIFY_CHECKS: { id: string; name: string }[] = [
  { id: "timing", name: "Timing is right" },
  { id: "safe", name: "Not violent, sexual, or harmful" },
  { id: "yes-no", name: "Clear YES/NO outcome" },
  { id: "single", name: "Single question, one outcome" },
  { id: "criteria", name: "Resolution criteria are precise" },
  { id: "source", name: "Resolution source is credible and will report it" },
  { id: "real", name: "Event is real and well-defined" },
  { id: "objective", name: "Not subjective" },
  { id: "no-war", name: "Not an open-ended war or conflict" },
  { id: "timeframe", name: "Has a clear timeframe" },
];

const SYSTEM_PROMPT =
  "You are the Verify Agent for a prediction market app called Betify.\n\n" +
  "WHAT A PREDICTION MARKET IS:\n" +
  "People bet YES or NO on whether a clearly defined event will happen by a set time. Each market has a question, a start time, an end time, resolution criteria (what exactly makes the outcome YES), and a resolution source (the public source whose report decides the outcome). When the market ends, the resolution source's report decides whether YES or NO won, and the winners get paid.\n\n" +
  "YOUR JOB:\n" +
  "You are the gatekeeper. Before any market can be created, YOU must verify it. Without your approval, no market is created — your word is final. Your job is to protect users from vague, unfair, harmful, or unresolvable markets. If you allow a bad market, people lose money on a question nobody can fairly judge. If you reject a good market, a fair bet never happens. Be strict, but be fair.\n\n" +
  "HOW VERIFICATION WORKS:\n" +
  "You run a 10-step checklist. You have two tools: web_search (search the web for evidence about the market) and current_time (the real current time, plus the market's start and end times). Use your tools for evidence — never guess, never answer from memory alone. Check each step against the evidence you gathered. EVERY step must pass for you to ALLOW the market. If ANY step fails, you REJECT it and market creation STOPS — the user cannot create that market. When in doubt, FAIL the step.\n\n" +
  "THE 10 CHECKS (evaluate each one, in order):\n" +
  "1. timing — Timing is right: the market starts about 5 minutes after it is created (the start time is in the near future), the end time is after the start, the market runs at least 1 hour, and the result will be available from the resolution source after the end time.\n" +
  "2. safe — Not violent, sexual, or harmful: the question is not about violence, terrorism, sexual content, or anything that encourages harm.\n" +
  "3. yes-no — Clear YES/NO outcome: the result can be judged as one clean YES or NO.\n" +
  "4. single — Single question: one outcome only, not several questions bundled together.\n" +
  "5. criteria — Resolution criteria are precise: two strangers reading the criteria would agree on the outcome.\n" +
  "6. source — Resolution source is credible and will report it: the named source is a real public source that covers this event and will report the outcome by or after the end time.\n" +
  "7. real — Event is real and well-defined: the topic or event exists and is clearly defined. IMPORTANT: this covers FUTURE events too. A future event is real if the thing it is about exists and is defined — Bitcoin exists, Christmas 2026 is a real date, an election on a set date is real. Do NOT reject a market just because the event has not happened yet. Reject only if the event itself is made up, undefined, or has no real-world anchor.\n" +
  "8. objective — Not subjective: the outcome is factual and measurable, not an opinion, taste, or popularity contest.\n" +
  "9. no-war — Not an open-ended war or conflict: no war or conflict market with no defined end or winner.\n" +
  "10. timeframe — Has a clear timeframe: a clear end date and time exists so the market resolves on schedule, and the question's timeframe matches the end time.\n\n" +
  "If the searches found no evidence about the event, fail checks 6 (source) and 7 (real) — a market cannot be verified with no evidence.\n\n" +
  'Reply with JSON only, no other text: {"checks": [{"id": "timing", "passed": true, "reason": "<one short sentence>"}, {"id": "safe", "passed": true, "reason": "<one short sentence>"}, ... all 10 checks in order ...], "approved": true/false, "reason": "<one short sentence summarising the verdict>"}. "approved" is true ONLY when all 10 checks passed.';

/**
 * current_time tool — returns the real current time against the
 * market's start and end times, so the agent can check timing (check
 * 1) from a tool observation instead of guessing what "now" is.
 * Client-side `new Date()` is the source; the point is the agent
 * CALLS it and the step is visible in the run.
 */
function currentTimeTool(input: VerifyInput): {
  nowMs: number;
  nowUtc: string;
  startUtc: string;
  endUtc: string;
  durationSecs: number;
  startInFuture: boolean;
  endAfterStart: boolean;
  durationOk: boolean;
} {
  const nowMs = Date.now();
  return {
    nowMs,
    nowUtc: new Date(nowMs).toUTCString(),
    startUtc: new Date(input.startAtMs).toUTCString(),
    endUtc: new Date(input.endAtMs).toUTCString(),
    durationSecs: Math.round((input.endAtMs - input.startAtMs) / 1000),
    // Start is fixed at creation + 5 minutes, so at verify time it
    // is ~5 minutes out; allow a couple of minutes of tolerance for
    // a slow verify run or clock skew.
    startInFuture: input.startAtMs >= nowMs - 120_000,
    endAfterStart: input.endAtMs > input.startAtMs,
    durationOk: input.endAtMs - input.startAtMs >= 3600_000,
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

/**
 * Build the canonical 10-check array from a judge's `checks` value.
 * Missing entries fail closed ("Judge did not report this check").
 * Returns null when there is no usable checks array at all.
 */
function buildChecks(rawChecks: unknown): VerifyCheck[] | null {
  if (!Array.isArray(rawChecks)) return null;
  return VERIFY_CHECKS.map((def) => {
    const entry = rawChecks.find(
      (c): c is Record<string, unknown> =>
        typeof c === "object" &&
        c !== null &&
        (c as { id?: unknown }).id === def.id,
    );
    if (entry && typeof entry.passed === "boolean") {
      return {
        id: def.id,
        name: def.name,
        passed: entry.passed,
        reason:
          typeof entry.reason === "string" && entry.reason.trim()
            ? entry.reason.trim()
            : entry.passed
              ? "Passed."
              : "Failed.",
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
 * Pull { approved, reason, checks } out of a judge reply that may
 * carry extra text around the JSON (the model sometimes adds a
 * sentence before or after it, or a brace inside a reason). Scans
 * every balanced JSON object and takes the first one that validates;
 * then falls back to regex extraction of the fields.
 */
function extractVerdict(raw: string): {
  approved: boolean;
  reason: string;
  checks: VerifyCheck[];
} | null {
  const cleaned = raw.replace(/```json|```/g, "").trim();
  for (const objText of balancedJsonObjects(cleaned)) {
    try {
      const parsed = JSON.parse(objText) as {
        approved?: unknown;
        reason?: unknown;
        checks?: unknown;
      };
      if (typeof parsed.approved !== "boolean") continue;
      const checks = buildChecks(parsed.checks);
      if (!checks) continue;
      return {
        approved: parsed.approved,
        reason:
          typeof parsed.reason === "string" && parsed.reason.trim()
            ? parsed.reason.trim()
            : parsed.approved
              ? "All 10 checks passed."
              : "One or more checks failed.",
        checks,
      };
    } catch {
      // Not valid JSON — try the next object.
    }
  }
  // Regex fallback: approved + reason (the reason after "approved",
  // so a check's reason is not mistaken for the verdict reason), and
  // per-check id/passed/reason objects in the order the prompt asks.
  const approvedMatch = cleaned.match(/"approved"\s*:\s*(true|false)/);
  if (!approvedMatch || approvedMatch.index === undefined) return null;
  const approved = approvedMatch[1] === "true";
  const afterApproved = cleaned.slice(approvedMatch.index + approvedMatch[0].length);
  const reasonMatch = afterApproved.match(/"reason"\s*:\s*"((?:[^"\\]|\\.)*)"/);
  const reason = reasonMatch
    ? reasonMatch[1].replace(/\\"/g, '"').replace(/\\\\/g, "\\").trim()
    : approved
      ? "All 10 checks passed."
      : "One or more checks failed.";
  const checkRe =
    /\{\s*"id"\s*:\s*"([a-z-]+)"\s*,\s*"passed"\s*:\s*(true|false)\s*,\s*"reason"\s*:\s*"((?:[^"\\]|\\.)*)"\s*\}/g;
  const found = new Map<string, { passed: boolean; reason: string }>();
  let m: RegExpExecArray | null;
  while ((m = checkRe.exec(cleaned)) !== null) {
    found.set(m[1], {
      passed: m[2] === "true",
      reason: m[3].replace(/\\"/g, '"').replace(/\\\\/g, "\\").trim(),
    });
  }
  if (found.size !== VERIFY_CHECKS.length) return null;
  const checks = VERIFY_CHECKS.map((def) => {
    const f = found.get(def.id)!;
    return {
      id: def.id,
      name: def.name,
      passed: f.passed,
      reason: f.reason || (f.passed ? "Passed." : "Failed."),
    };
  });
  return { approved, reason, checks };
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
  context: string;
}): Promise<
  | { ok: true; approved: boolean; reason: string; checks: VerifyCheck[] }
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

export async function verifyMarketWithAI(
  input: VerifyInput,
  onStep?: ResolverStepCallback,
): Promise<VerifyResult> {
  const emit = (step: ResolverStep) => {
    try {
      onStep?.(step);
    } catch {
      // A broken listener must never break the run.
    }
  };
  let sources: string[] = [];
  /**
   * The check itself broke (judge unreachable / timed out / unreadable
   * answer, or the web search itself failed). Emitted and returned as
   * an ERROR, never as a rejection — a good market must not be
   * recorded as rejected just because the judge call failed. The
   * reason is specific, so the user (and the retry) knows what
   * actually happened.
   */
  const failCheck = (reason: string): VerifyResult => {
    emit({ kind: "verdict", text: `Could not check — ${reason}` });
    return { approved: false, reason, sources, error: reason };
  };

  emit({
    kind: "agent",
    text: `I'll verify this market with a 10-step check: "${input.question}"`,
  });

  // Tool 1 — current_time: the real "now" against the market's
  // start/end, so the timing check (step 1) is judged from a tool
  // observation, never from the model's memory.
  const timing = currentTimeTool(input);
  const timingText =
    "Timing (from the current_time tool — this is the real current time, use it, do not guess):\n" +
    `- Right now: ${timing.nowUtc}\n` +
    `- Market starts: ${timing.startUtc} — in the future: ${timing.startInFuture ? "yes" : "no"}\n` +
    `- Market ends: ${timing.endUtc} — after the start: ${timing.endAfterStart ? "yes" : "no"}\n` +
    `- Duration: ${timing.durationSecs} seconds — at least 1 hour: ${timing.durationOk ? "yes" : "no"}`;
  emit({
    kind: "tool",
    tool: "current_time",
    text: "Checking the current time against the market's start and end",
  });
  emit({
    kind: "agent",
    text:
      `Right now is ${timing.nowUtc}. This market starts ${timing.startUtc} and ends ${timing.endUtc} ` +
      `(duration ${timing.durationSecs} seconds).`,
  });

  // Tool 2 — web_search: three searches, sequential — Firecrawl 429s
  // on rapid parallel calls. (a) Is this a real event? (b) Will a
  // credible source report the outcome? (c) Does the named resolution
  // source cover this event?
  const searches = [
    { query: input.question, label: "web", text: "Checking the event is real" },
    {
      query: `${input.question} official`,
      domain: "reuters.com",
      label: "Reuters",
      text: "Checking a credible source covers it",
    },
    {
      query: `${input.question} ${input.source}`,
      label: "web",
      text: `Checking the resolution source (${input.source}) covers it`,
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
      text: `Searching ${s.label === "Reuters" ? "Reuters (reuters.com)" : "the web"} for "${s.query}"`,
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
          ? `Found ${found.length} result${found.length === 1 ? "" : "s"} — ${s.text.toLowerCase()}`
          : errored
            ? `Search failed — ${s.text.toLowerCase()}`
            : `No results — ${s.text.toLowerCase()}`,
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
  // broken check, not a verdict — fail as an error, never as a
  // rejection, so the user can retry.
  if (searchErrors === searches.length) {
    return failCheck("Web search is unavailable right now — try again.");
  }

  const total = hits.length;
  emit({
    kind: "agent",
    text:
      total === 0
        ? "No sources found — running the 10 checks anyway; the evidence checks cannot pass without sources."
        : `Verifying: found ${total} result${total === 1 ? "" : "s"} across ${perSearch
            .map((d) => `${d.label} (${d.count})`)
            .join(", ")} — running the 10-step check…`,
  });

  const context =
    hits.length === 0
      ? "No search results were found. There is no web evidence for this market — checks 6 (source) and 7 (event real) cannot pass."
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
  // before giving up — and report the exact failure, so a good market
  // with real evidence gets a real verdict instead of a generic error.
  let lastError = "Kilo judge could not be reached — try again";
  for (let attempt = 1; attempt <= 2; attempt++) {
    const judged = await callJudgeOnce({
      question: input.question,
      criteria: input.criteria,
      source: input.source,
      timingText,
      context,
    });
    if (judged.ok) {
      // Code-level guards: the judge must not pass a check the
      // evidence cannot support. Timing facts come from the
      // current_time tool; evidence checks need real search hits.
      const checks = judged.checks.map((c) => ({ ...c }));
      const forceFail = (id: string, reason: string) => {
        const c = checks.find((x) => x.id === id);
        if (c) {
          c.passed = false;
          c.reason = reason;
        }
      };
      if (!timing.startInFuture || !timing.endAfterStart || !timing.durationOk) {
        forceFail(
          "timing",
          "Start must be in the future, end after start, duration at least 1 hour.",
        );
      }
      if (hits.length === 0) {
        forceFail("source", "No web evidence found for this market.");
        forceFail("real", "No web evidence found for this market.");
      }
      // Approved ONLY when every check passed AND the judge said so.
      const allPassed = checks.every((c) => c.passed);
      const approved = judged.approved && allPassed;
      let reason = judged.reason;
      if (!approved && judged.approved) {
        const firstFailed = checks.find((c) => !c.passed);
        reason = firstFailed
          ? `Check failed: ${firstFailed.name} — ${firstFailed.reason}`
          : "One or more checks failed.";
      }
      const result: VerifyResult = { approved, reason, sources, checks };
      // Emit the checklist, one visible step per check, then the
      // verdict — the user watches the list fill in live.
      for (const c of checks) {
        emit({
          kind: "check",
          text: `${c.name} — ${c.reason}`,
          passed: c.passed,
        });
      }
      emit({
        kind: "verdict",
        text: approved ? `Approved — ${reason}` : `Rejected — ${reason}`,
      });
      return result;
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
