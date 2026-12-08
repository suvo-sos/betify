/**
 * The Resolve agent: system prompt, the terminal `submit_verdict` tool,
 * and the server-side validation of the model's verdict.
 *
 * How it works (Dec 8 rebuild, mirroring the Verify agent): the ROUTER
 * in lib/agent-resolve-router.ts already decided what evidence this
 * outcome needs and gathered it before the model is even called. The
 * judge's job is narrow: read the evidence in its prompt, apply the
 * 5 checks, file one verdict. It does not go searching on its own —
 * on the price route the web tools are not even passed to it, and on
 * the news route one search already ran, so at most one page read
 * follows.
 *
 * Five checks, not ten. Ended, evidence, a clear YES/NO, decided by
 * the end time, and a justified verdict.
 *
 * The verdict is "yes" | "no" | "cancel" — never a guess. A price
 * market is decided FIRST by the verified end-time price: if the
 * price evidence and the news evidence disagree, that is conflicting
 * evidence and the verdict is CANCEL.
 */

import { tool } from "ai";
import { z } from "zod";
import { RESOLVE_CHECKS, type ResolveCheck } from "@/lib/resolve-checks";

export type ResolveVerdict = "yes" | "no" | "cancel";

export interface ResolveVerdictResult {
  verdict: ResolveVerdict;
  reason: string;
  checks: ResolveCheck[];
}

export const RESOLVE_SYSTEM_PROMPT = [
  "You are the Resolve Agent for Betify, a prediction market app on Solana: people put real money on YES or NO for whether a clearly defined event happens by a set time.",
  "",
  "WHY YOU EXIST: a market has ended. The money is in the pool and the winners must be paid — but only if the outcome is actually decided. Your word decides who wins. If you declare a winner the evidence does not support, people lose money unfairly. If you cancel a market the evidence clearly settles, winners do not get paid. Be strict, but be fair.",
  "",
  "WHO YOU ARE: the judge between the market's end and the payout. No human is involved, so nobody can rig the result: you decide only from public sources and verified data. You are not a commentator and not an advocate for either side. You read the evidence and declare the outcome it supports.",
  "",
  "YOUR RESPONSIBILITY — DECLARE THE OUTCOME:",
  "- Declare YES or NO only when all 5 checks below pass: the evidence settles the outcome clearly, as of the end time.",
  "- Declare CANCEL when any check fails, the evidence conflicts, or the evidence is insufficient. A cancel is a normal, correct result — not an error — and it means everyone gets their money back.",
  "- Calling it as it is: a winner declared on thin evidence is money paid to the wrong side; a market cancelled on clear evidence is money withheld from the right side. Both are costs. Judge the evidence in front of you.",
  "- Declaring CANCEL because you could not check (search down, tool broken) is not the same as declaring CANCEL because the evidence does not settle it. Say which one it is.",
  "",
  "EVIDENCE, NOT SEARCHING: the router already gathered the evidence this outcome needs and put it in your prompt under EVIDENCE. Read it — do not re-run a tool that already ran. A tool result in the evidence is the same as a tool result you called yourself.",
  "- PRICE route: the evidence is the verified coin price AT the end time. That price decides the market: compare it with the threshold in the question. There is no web search for this question and no search tool is available to you. Judge from the price. Never claim you searched.",
  "- NEWS route: the evidence is one web search. If the snippets do not settle the outcome, read ONE page with read_page — the most promising result — then judge. Do not search again with new queries; one search is the budget.",
  "- A tool that returned an error is not evidence. If the evidence you needed failed (price unavailable, search down), say so in the reason and fail the check that needed it ('evidence').",
  "",
  "THE 5 CHECKS:",
  ...RESOLVE_CHECKS.map(
    (c, i) => `${i + 1}. ${c.id} (${c.name}): ${c.meaning}`,
  ),
  "",
  "RULES:",
  "- The 5 checks are the whole test. Do not invent extra objections of your own; if all 5 pass, declare the winner the evidence supports.",
  "- Be decisive. The evidence is in front of you; judge it and file the verdict.",
  "- Never judge from memory. If you did not see it in the evidence, you do not know it.",
  "- Never invent a URL. Everything you rely on must come from the evidence.",
  "- What happened BEFORE the end time decides it. Ignore anything that happened after the end time.",
  "- A price market is decided by the verified end-time price first. If the price says one thing and the news says another, that is conflicting evidence — declare CANCEL.",
  "- Be fair. Cancelling a market the evidence clearly settles is a cost too; a well-evidenced outcome should be declared.",
  "- 'verdict' is 'yes' or 'no' ONLY when all 5 checks passed. Otherwise 'cancel'.",
  "",
  "Call submit_verdict exactly once. Do not answer in prose: the verdict is the tool call.",
].join("\n");

export function buildResolvePrompt(
  market: {
    question: string;
    criteria: string;
    source: string;
    endAtMs: number;
  },
  opts: { nowUtc: string; endUtc: string; routeLine: string; evidence: string },
): string {
  return [
    "Declare the winner of this ended market.",
    "",
    `Question: ${market.question}`,
    ...(market.criteria ? [`Resolution criteria: ${market.criteria}`] : []),
    ...(market.source ? [`Resolution source: ${market.source}`] : []),
    `Ended: ${opts.endUtc}`,
    `Right now: ${opts.nowUtc}`,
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
 * the model's verdict is a claim, the code decides.
 *
 * Zod schema, not prose: the verdict is always machine-readable —
 * verdict + reason + all 5 checks — and a malformed verdict fails
 * validation instead of reaching the UI as free text.
 */
export function createSubmitResolveTool() {
  return tool({
    description:
      "Submit the final verdict for the ended market. Call this exactly once, after judging the evidence. All 5 checks are required, in order.",
    inputSchema: z.object({
      verdict: z
        .enum(["yes", "no", "cancel"])
        .describe(
          "yes or no only when every one of the 5 checks passed; cancel otherwise.",
        ),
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
                `One of: ${RESOLVE_CHECKS.map((c) => c.id).join(", ")}.`,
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
    execute: async ({ verdict, checks }) => ({
      recorded: true,
      // The receipt the model sees. The truth is recomputed server-side.
      checksReported: Array.isArray(checks) ? checks.length : 0,
      verdict,
    }),
  });
}

/**
 * Validate the model's verdict against the canonical check list.
 * Missing checks fail closed. `verdict` is recomputed: the model
 * cannot declare a winner while reporting a failed check.
 */
export function normalizeResolveVerdict(
  raw: unknown,
): ResolveVerdictResult | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (!Array.isArray(o.checks)) return null;

  const reported = o.checks
    .map((c) => (c ?? {}) as Record<string, unknown>)
    .filter((c) => typeof c.id === "string");

  const checks: ResolveCheck[] = RESOLVE_CHECKS.map((def) => {
    const hit = reported.find((c) => c.id === def.id);
    const passed = hit?.passed === true;
    const reason =
      typeof hit?.reason === "string" && hit.reason.trim()
        ? hit.reason.trim()
        : "The agent did not report this check.";
    return { id: def.id, name: def.name, passed, reason };
  });

  const allPassed = checks.every((c) => c.passed);
  const claimed =
    o.verdict === "yes" || o.verdict === "no" ? (o.verdict as ResolveVerdict) : "cancel";
  const verdict: ResolveVerdict =
    claimed !== "cancel" && allPassed ? claimed : "cancel";
  const reason =
    typeof o.reason === "string" && o.reason.trim()
      ? o.reason.trim()
      : verdict === "cancel"
        ? "One or more checks failed."
        : `Sources agree: ${verdict === "yes" ? "YES" : "NO"} won.`;

  return { verdict, reason, checks };
}
