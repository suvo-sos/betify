"use client";

/**
 * Verifier — the AI agent whose ONLY job is to check a proposed
 * prediction market before it is listed as Upcoming.
 *
 * Suvo's design: the user enters a question, a start time and an end
 * time, resolution criteria and a resolution source. The Verify button
 * runs this agent. It searches the web (Firecrawl, through the same
 * /api/resolve/search route the Resolver uses) about the question's
 * credibility and whether it is eligible to list. If yes, the market
 * is listed as Upcoming. If it is weird or ineligible, the agent does
 * not allow it to open.
 *
 * Architecture — ReAct (Reason + Act), the standard multi-tool agent
 * loop: Thought → one tool call → Observation, repeated until the
 * model has enough evidence to judge, bounded by a fixed step plan.
 * The agent reasons over fresh search evidence instead of guessing
 * from memory, and every step is emitted live so the user can watch
 * it work (same visible-run pattern as the Resolver).
 *
 * Tools: web_search only (Firecrawl via /api/resolve/search).
 * Judge: Kilo Gateway free model (`kilo-auto/free`, anonymous — no
 * key), same as the gatekeeper and resolver. Fails CLOSED: any error,
 * no sources, or unclear evidence → rejected. Verification needs NO
 * SOL — it is an AI check plus a DB write, never a chain transaction.
 */

import type { ResolverStep, ResolverStepCallback } from "@/lib/resolver";

const KILO_URL = "https://ai-gateway.kilo.ai/api/v1/chat/completions";
const KILO_MODEL = "kilo-auto/free";

export interface VerifyInput {
  question: string;
  criteria: string;
  source: string;
  startAtMs: number;
  endAtMs: number;
}

export interface VerifyResult {
  approved: boolean;
  reason: string;
  sources: string[];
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

const SYSTEM_PROMPT =
  "You are a strict verifier for a prediction market. A user proposes a YES/NO market with a question, resolution criteria (what exactly makes it YES), a resolution source (who decides the outcome), and a start and end time. " +
  "Approve ONLY if ALL of these are true: the question has ONE clear YES/NO outcome; the event is real (the web search found real coverage of it, not just the question itself); the resolution criteria are precise enough that two strangers would agree on the outcome; the named resolution source is a credible public source that will report the outcome by the end time. " +
  "Reject if the question is vague, has no clear winner or loser, is about a war or conflict with no defined end or winner, is a subjective opinion with no measurable result, has no timeframe, has no credible source, or the search found no real evidence the event exists. " +
  "Never approve on a guess — when in doubt, REJECT. " +
  'Reply with JSON only, no other text: {"approved": true/false, "reason": "<one short sentence>"}.\n\n' +
  "The search results are the evidence. If the searches found nothing about the event, the event is not real enough to list.";

async function searchOnce(
  query: string,
  domain?: string,
): Promise<SearchHit[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch("/api/resolve/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(domain ? { query, domain } : { query }),
      signal: controller.signal,
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { results?: unknown[] };
    if (!Array.isArray(data.results)) return [];
    return data.results
      .map((it) => {
        const o = it as Record<string, unknown>;
        return {
          title: typeof o.title === "string" ? o.title : "",
          url: typeof o.url === "string" ? o.url : "",
          snippet: typeof o.snippet === "string" ? o.snippet : "",
        };
      })
      .filter((r) => r.url && r.title);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Pull { approved, reason } out of a judge reply that may carry extra
 * text around the JSON (the model sometimes adds a sentence before or
 * after it, or a brace inside the reason). First try a balanced-brace
 * JSON parse; then fall back to pulling the two fields out by regex.
 * The old greedy `/\{[\s\S]*\}/` + JSON.parse threw whenever the reply
 * had a stray brace — and that throw collapsed into the generic
 * "could not check" error with no verdict at all.
 */
function extractVerdict(raw: string): { approved: boolean; reason: string } | null {
  const cleaned = raw.replace(/```json|```/g, "").trim();
  const start = cleaned.indexOf("{");
  if (start === -1) return null;
  // Balanced-brace scan: the first JSON object, however much text
  // follows it.
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < cleaned.length; i++) {
    const ch = cleaned[i];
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
        try {
          const parsed = JSON.parse(cleaned.slice(start, i + 1)) as {
            approved?: unknown;
            reason?: unknown;
          };
          if (typeof parsed.approved === "boolean") {
            return {
              approved: parsed.approved,
              reason:
                typeof parsed.reason === "string" && parsed.reason.trim()
                  ? parsed.reason.trim()
                  : parsed.approved
                    ? "Clear, verifiable YES/NO market with a real event and a credible source."
                    : "Not a clear, verifiable market.",
            };
          }
        } catch {
          // Fall through to the regex extraction below.
        }
        break;
      }
    }
  }
  // Regex fallback: the two fields, wherever they sit in the reply.
  const approvedMatch = cleaned.match(/"approved"\s*:\s*(true|false)/);
  if (!approvedMatch) return null;
  const approved = approvedMatch[1] === "true";
  const reasonMatch = cleaned.match(/"reason"\s*:\s*"((?:[^"\\]|\\.)*)"/);
  const reason = reasonMatch
    ? reasonMatch[1].replace(/\\"/g, '"').replace(/\\\\/g, "\\").trim()
    : approved
      ? "Clear, verifiable YES/NO market with a real event and a credible source."
      : "Not a clear, verifiable market.";
  return { approved, reason };
}

/**
 * One call to the Kilo judge. Returns the verdict, or a SPECIFIC error
 * reason — never a generic fallback. Callers retry once on a transient
 * error before giving up.
 */
async function callJudgeOnce(args: {
  question: string;
  criteria: string;
  source: string;
  startDate: string;
  endDate: string;
  context: string;
}): Promise<
  | { ok: true; approved: boolean; reason: string }
  | { ok: false; error: string }
> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25_000);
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
              `Resolution source: "${args.source}"\n` +
              `Starts: ${args.startDate}\nEnds: ${args.endDate}\n\n` +
              `Search results:\n${args.context}\n\nApprove or reject this market?`,
          },
        ],
        temperature: 0.2,
        max_tokens: 300,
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
    const raw = (
      data as { choices?: Array<{ message?: { content?: string | null } }> }
    ).choices?.[0]?.message?.content;
    if (!raw || typeof raw !== "string") {
      return { ok: false, error: "Kilo judge returned no answer — try again" };
    }
    const verdict = extractVerdict(raw);
    if (!verdict) {
      return { ok: false, error: "Kilo judge's answer was not readable — try again" };
    }
    return { ok: true, ...verdict };
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") {
      return { ok: false, error: "Kilo judge timed out (25s) — try again" };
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
  /** A real rejection: the evidence says this market is not eligible. */
  const fail = (result: VerifyResult): VerifyResult => {
    emit({ kind: "verdict", text: `Rejected — ${result.reason}` });
    return result;
  };
  /**
   * The check itself broke (judge unreachable / timed out / unreadable
   * answer). Emitted and returned as an ERROR, never as a rejection —
   * a good market must not be recorded as rejected just because the
   * judge call failed. The reason is specific, so the user (and the
   * retry) knows what actually happened.
   */
  const failCheck = (reason: string): VerifyResult => {
    emit({ kind: "verdict", text: `Could not check — ${reason}` });
    return { approved: false, reason, sources, error: reason };
  };

  emit({
    kind: "agent",
    text: `I'll verify this market: "${input.question}"`,
  });

  // Three searches, sequential — Firecrawl 429s on rapid parallel calls.
  // (a) Is this a real event? (b) Will a credible source report the
  // outcome? (c) Does the named resolution source cover this event?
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
  for (const s of searches) {
    emit({
      kind: "tool",
      tool: "web_search",
      query: s.query,
      text: `Searching ${s.label === "Reuters" ? "Reuters (reuters.com)" : "the web"} for "${s.query}"`,
    });
    const found = await searchOnce(s.query, s.domain);
    perSearch.push({ label: s.label, count: found.length });
    emit({
      kind: "result",
      tool: "web_search",
      query: s.query,
      text:
        found.length > 0
          ? `Found ${found.length} result${found.length === 1 ? "" : "s"} — ${s.text.toLowerCase()}`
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
  const sources = hits.map((h) => h.url);

  const total = hits.length;
  emit({
    kind: "agent",
    text:
      total === 0
        ? "No sources found — nothing to verify against."
        : `Verifying: found ${total} result${total === 1 ? "" : "s"} across ${perSearch
            .map((d) => `${d.label} (${d.count})`)
            .join(", ")} — checking the question, criteria and source…`,
  });
  if (hits.length === 0) {
    return fail({
      approved: false,
      reason: "No web evidence this event is real.",
      sources,
    });
  }

  const context = hits
    .slice(0, 12)
    .map(
      (h, i) =>
        `[${i + 1}] ${h.title}\n${h.snippet.slice(0, 400)}\nSource: ${h.url}`,
    )
    .join("\n\n");

  const startDate = new Date(input.startAtMs).toUTCString();
  const endDate = new Date(input.endAtMs).toUTCString();
  emit({
    kind: "agent",
    text: "Weighing the evidence to decide if this market can list…",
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
      startDate,
      endDate,
      context,
    });
    if (judged.ok) {
      const result: VerifyResult = {
        approved: judged.approved,
        reason: judged.reason,
        sources,
      };
      emit({
        kind: "verdict",
        text: judged.approved
          ? `Approved — ${judged.reason}`
          : `Rejected — ${judged.reason}`,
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
