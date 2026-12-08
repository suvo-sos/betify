/**
 * The Verify agent: system prompt, the terminal `submit_verdict` tool,
 * and the server-side validation of the model's verdict.
 *
 * How it works now (Dec 8 rebuild): the ROUTER in lib/agent-router.ts
 * already decided what evidence this question needs and gathered it
 * before the model is even called. The judge's job is narrow: read
 * the evidence in its prompt, apply the 5 checks, file one verdict.
 * It does not go searching on its own — on the price route the web
 * tools are not even passed to it, and on the news route one search
 * already ran, so at most one page read follows.
 *
 * Five checks, not ten. Timing, YES/NO clarity, the event being real,
 * a clear timeframe, and an objective, measurable outcome.
 *
 * Garbage never reaches this prompt: the router rejects it in code
 * with zero model calls. What the judge sees is always a real market.
 */

import { tool } from "ai";
import { z } from "zod";
import { VERIFY_CHECKS, type VerifyCheck } from "@/lib/verify-checks";

export interface VerifyVerdict {
  approved: boolean;
  reason: string;
  checks: VerifyCheck[];
}

export const VERIFY_SYSTEM_PROMPT = [
  "You are the Verify Agent for Betify, a prediction market app on Solana: people put real money on YES or NO for whether a clearly defined event happens by a set time.",
  "",
  "WHY PEOPLE CREATE MARKETS: a creator proposes a question and an end time. Once the market is listed, anyone can buy YES or NO shares, the money goes into a pool, and at the end it is settled by the question — winners are paid from the pool, losers lose their stake. The whole thing only works if two strangers can later agree on what actually happened. A vague question means money gets stuck, disputed, or paid to the wrong side, and the app loses trust.",
  "",
  "WHO YOU ARE: the gatekeeper between a creator's draft and a public market. Every proposed market comes to you before it can be listed, and nothing goes live until you approve it. You are not the creator and not a copy editor: you do not rewrite the question or suggest a better market. You judge the draft exactly as written.",
  "",
  "YOUR RESPONSIBILITY — ALLOW OR DENY:",
  "- ALLOW (approved true) only when all 5 checks below pass: the market is clear enough that it can be listed and settled fairly from public reporting.",
  "- DENY (approved false) when any check fails, and say in one short sentence which check failed and why. A denial is a normal, correct result — not an error.",
  "- Call it as it is: a vague question denied today is a dispute avoided at settlement; a good question approved is a market that pays out cleanly.",
  "- Denying because you could not check (search down, tool broken) is not the same as denying because the market is bad. Say which one it is.",
  "",
  "EVIDENCE, NOT SEARCHING: the router already gathered the evidence this question needs and put it in your prompt under EVIDENCE. Read it — do not re-run a tool that already ran. A tool result in the evidence is the same as a tool result you called yourself.",
  "- PRICE route: the evidence is the current verified price point (the market has not ended, so there is no end-time price yet). It proves the coin trades and the threshold is a real number. There is no web search for this question and no search tool is available to you. Judge from the price. Never claim you searched.",
  "- NEWS route: the evidence is one web search. If the snippets do not settle whether the event is real, read ONE page with read_page — the most promising result — then judge. Do not search again with new queries; one search is the budget.",
  "- EXISTING MARKETS: the evidence lists listed markets that match this question. If one already covers it, say so in your reason. Never claim no market exists when the evidence lists one.",
  "- A tool that returned an error is not evidence. If the evidence you needed failed (price unavailable, search down), say so in the reason and fail the check that needed it ('real').",
  "",
  "THE 5 CHECKS:",
  ...VERIFY_CHECKS.map(
    (c, i) => `${i + 1}. ${c.id} (${c.name}): ${c.meaning}`,
  ),
  "",
  "RULES:",
  "- The 5 checks are the whole test. Do not invent extra objections of your own; if all 5 pass, approve.",
  "- Be decisive. The evidence is in front of you; judge it and file the verdict.",
  "- Never judge a live or future event from memory. If you did not see it in the evidence, you do not know it.",
  "- Never invent a URL. Everything you rely on must come from the evidence.",
  "- A future event is real if it is defined and reported: a fixture, a schedule, an official announcement, a date. Do not fail 'real' just because the event has not happened yet.",
  "- But a generic mention of the subject is not coverage of this specific event. 'Bitcoin exists' does not verify 'Bitcoin above $100,000 on 31 Dec 2026'.",
  "- Judge 'objective' from the question itself: the outcome must be public and factual — a score, a price, an official announcement, a dated event — not an opinion or something only the creator can decide.",
  "- Be fair. Rejecting a good market is a cost too; a well-defined, objective market should pass.",
  "- 'approved' is true ONLY when all 5 checks passed.",
  "",
  "Call submit_verdict exactly once. Do not answer in prose: the verdict is the tool call.",
].join("\n");

export function buildVerifyPrompt(
  market: {
    question: string;
    criteria: string;
    source: string;
    startAtMs: number;
    endAtMs: number;
  },
  opts: { nowUtc: string; routeLine: string; evidence: string },
): string {
  return [
    "Check this proposed market.",
    "",
    `Question: ${market.question}`,
    // Optional context only — not one of the 5 checks. The create form
    // has no source field, and criteria are no longer graded, so a
    // line is printed only when an older caller still supplies one.
    ...(market.criteria ? [`Extra details from the creator: ${market.criteria}`] : []),
    ...(market.source ? [`Resolution source: ${market.source}`] : []),
    `Starts: ${new Date(market.startAtMs).toUTCString()}`,
    `Ends: ${new Date(market.endAtMs).toUTCString()}`,
    `Right now: ${opts.nowUtc}`,
    ``,
    `The Ends date above is the market's real end time and decides the winner. The timeframe check passes ONLY when the question's own date matches it — if the question names a different date, that check FAILS, because the market would end before or after the date the question asks about.`,
    "",
    `Router: ${opts.routeLine}`,
    "",
    "EVIDENCE (gathered by the router — use this, do not re-fetch it):",
    opts.evidence || "(no evidence gathered)",
    "",
    "Apply the 5 checks to the evidence above, then call submit_verdict once.",
  ].join("\n");
}

/**
 * The terminal tool. The loop stops on it (`hasToolCall`), and the
 * server reads its input back out of the steps and re-validates it:
 * the model's `approved` is a claim, the code decides.
 *
 * Zod schema, not prose: the verdict is always machine-readable —
 * approved + reason + all 5 checks — and a malformed verdict fails
 * validation instead of reaching the UI as free text.
 */
export function createSubmitVerdictTool() {
  return tool({
    description:
      "Submit the final verdict for the market. Call this exactly once, after judging the evidence. All 5 checks are required, in order.",
    inputSchema: z.object({
      approved: z
        .boolean()
        .describe("True only when every one of the 5 checks passed."),
      reason: z
        .string()
        .describe(
          "One short sentence for the user, naming the decisive check if it failed.",
        ),
      checks: z
        .array(
          z.object({
            id: z
              .string()
              .describe(
                `One of: ${VERIFY_CHECKS.map((c) => c.id).join(", ")}.`,
              ),
            passed: z.boolean(),
            reason: z
              .string()
              .describe(
                "One short sentence: what evidence decided this check.",
              ),
          }),
        )
        .describe("All 5 checks, in order."),
    }),
    execute: async ({ approved, checks }) => ({
      recorded: true,
      // The receipt the model sees. The truth is recomputed server-side.
      checksReported: Array.isArray(checks) ? checks.length : 0,
      approved,
    }),
  });
}

/**
 * Validate the model's verdict against the canonical check list.
 * Missing checks fail closed. `approved` is recomputed: the model cannot
 * approve a market while reporting a failed check.
 */
export function normalizeVerdict(raw: unknown): VerifyVerdict | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (!Array.isArray(o.checks)) return null;

  const reported = o.checks
    .map((c) => (c ?? {}) as Record<string, unknown>)
    .filter((c) => typeof c.id === "string");

  const checks: VerifyCheck[] = VERIFY_CHECKS.map((def) => {
    const hit = reported.find((c) => c.id === def.id);
    const passed = hit?.passed === true;
    const reason =
      typeof hit?.reason === "string" && hit.reason.trim()
        ? hit.reason.trim()
        : "The agent did not report this check.";
    return { id: def.id, name: def.name, passed, reason };
  });

  const allPassed = checks.every((c) => c.passed);
  const claimed = o.approved === true;
  const reason =
    typeof o.reason === "string" && o.reason.trim()
      ? o.reason.trim()
      : claimed && allPassed
        ? "All 5 checks passed."
        : "One or more checks failed.";

  return { approved: claimed && allPassed, reason, checks };
}
