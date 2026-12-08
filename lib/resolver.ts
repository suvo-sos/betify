"use client";

/**
 * Resolver client — the agent that declares the winner of an ended
 * prediction market.
 *
 * Rebuilt Dec 8 to mirror the Verify agent: the agent itself is the
 * tool loop in `app/api/agent/route.ts` (kind "resolve"). This module
 * is the thin client: it POSTs the market, reads the NDJSON event
 * stream, and turns each event into a `ResolverStep` so the run
 * renders in the existing trace UI as it happens.
 *
 * Why the loop lives on the server: the Kilo and Firecrawl keys must
 * never reach the browser, and a browser-side fetch to the gateway is
 * blocked by CORS anyway.
 *
 * The old client did the whole thing in the browser: 10 checks, five
 * sequential domain-locked searches (CNN / NYT / Reuters / BBC /
 * CoinDesk or Bloomberg), and a free Kilo judge whose JSON had to be
 * fished out of prose with a balanced-brace scanner. It was slow
 * (~90s+ for a price market that needs no search at all), it judged
 * from search snippets without ever reading an article, and the
 * domain lock got the wrong result for markets the big outlets do
 * not cover. The new flow is router-first, 5 checks, one search at
 * most, and a Zod-validated verdict — the same shape as verify.
 *
 * The server decides the verdict; the client only renders it. A
 * verdict of yes/no only stands when all 5 checks passed (the
 * server recomputes that). An `error` means the run failed — the
 * caller must NOT record it as a cancellation; the market stays
 * unresolved and can be retried.
 */

import { RESOLVE_CHECKS, type ResolveCheck } from "@/lib/resolve-checks";

export { RESOLVE_CHECKS };
export type { ResolveCheck };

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

export interface ResolverResult {
  verdict: ResolverVerdict;
  reason: string;
  sources: string[];
  /** The 5-check list, in order. Present on a real verdict. */
  checks?: ResolveCheck[];
  /**
   * Set when the agent FAILED to check the market (the run errored,
   * the model never filed a verdict, or the answer was unreadable).
   * This is NOT a real CANCEL. The verdict stays "cancel"
   * (fail-closed, never guess a winner), but the caller must NOT
   * record it as a final cancellation: the market stays unresolved
   * and can be retried.
   */
  error?: string;
}

/**
 * One visible step of a resolver run — the user sees the whole run as a
 * chat thread: what the agent says, the tools it calls, the tool
 * responses (the actual sources), the 5 checks, and the final verdict.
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

/** A 12-step loop with page reads is slow: give it three minutes. */
const RUN_TIMEOUT_MS = 180_000;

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

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

/** What the trace calls each tool, and what it shows as the target. */
function toolStep(
  name: string,
  input: Record<string, unknown>,
): { tool: string; text: string; query?: string } {
  if (name === "search_web") {
    const q = str(input.query);
    return {
      tool: "web_search",
      text: q ? `Searching the web for "${q}"` : "Searching the web",
      query: q || undefined,
    };
  }
  if (name === "read_page") {
    const u = str(input.url);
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
    const c = str(input.coin);
    return {
      tool: "coin_price",
      text: c ? `Reading the ${c} price` : "Reading the coin price",
      query: c || undefined,
    };
  }
  if (name === "get_existing_markets") {
    return { tool: "existing_markets", text: "Checking existing markets" };
  }
  return { tool: name, text: `Calling ${name}` };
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

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RUN_TIMEOUT_MS);
  const failCheck = (reason: string): ResolverResult => {
    emit({ kind: "verdict", text: `Could not check — ${reason}` });
    return { verdict: "cancel", reason, sources: [], error: reason };
  };

  emit({
    kind: "agent",
    text: `Declaring the winner with the agent loop: "${input.question}"`,
  });

  let res: Response;
  try {
    res = await fetch("/api/agent", {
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
    if (e instanceof DOMException && e.name === "AbortError") {
      return failCheck("The agent run timed out. Try again.");
    }
    return failCheck("Could not reach the agent. Check your connection.");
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
      const text = typeof ev.d === "string" ? ev.d.trim() : "";
      if (text) emit({ kind: "agent", text });
      return;
    }

    if (ev.t === "tool") {
      const { tool, text, query } = toolStep(ev.d.name, ev.d.input ?? {});
      emit({ kind: "tool", tool, query, text });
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
      verdict = {
        verdict:
          ev.d.verdict === "yes" || ev.d.verdict === "no"
            ? ev.d.verdict
            : "cancel",
        reason: str(ev.d.reason) || "No reason given.",
        sources: Array.isArray(ev.d.sources) ? ev.d.sources : [],
        checks,
      };
      return;
    }

    if (ev.t === "error") {
      runError = str(ev.d) || "The agent run failed.";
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
    if (e instanceof DOMException && e.name === "AbortError") {
      return failCheck("The agent run timed out. Try again.");
    }
    if (!verdict) {
      return failCheck("The agent stream broke before a verdict. Try again.");
    }
  } finally {
    clearTimeout(timer);
  }

  if (!verdict) {
    return failCheck(runError ?? "The agent did not reach a verdict. Try again.");
  }
  return verdict;
}
