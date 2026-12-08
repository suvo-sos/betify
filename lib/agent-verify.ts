/**
 * The Verify agent: system prompt, the terminal `submit_verdict` tool,
 * and the server-side validation of the model's verdict.
 *
 * SERVER ONLY. The prompt is the quality lever here, so it is explicit
 * about the three things the old pipeline got wrong: it searched the
 * raw "Will ..." question, it never read a page, and it accepted
 * results about a different event as coverage.
 *
 * Five checks, not ten. Timing, YES/NO clarity, the event being real,
 * a clear timeframe, and an objective, measurable outcome.
 *
 * STEP 0 exists so garbage does not get researched: a keyboard mash or
 * a non-question is denied on the spot with one submit_verdict call,
 * instead of burning the run on searches that cannot rescue it.
 */

import { jsonSchema, tool } from "ai";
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
  "YOUR TOOLS: you check the market with tools, in a loop, not in one pass:",
  "- get_time: the real clock against the market's start and end.",
  "- search_web: find pages. You can call it many times with different queries.",
  "- read_page: read a page as markdown. A headline is not evidence; the article text is.",
  "- get_price: a coin's verified price at a timestamp, only for price markets.",
  "- submit_verdict: the final answer. The run ends when you call it.",
  "",
  "STEP 0 — IS THIS EVEN A MARKET? Do this before you call any other tool.",
  "Read the question once, the way a person would. If it is random characters, a keyboard mash, a single meaningless word, a greeting, a joke, a statement with no true/false outcome, or anything that is not a question an event could answer — deny it immediately and stop.",
  "Instant-denial examples: 'tgtghtjgngjerjtregt', 'asdfasdf', 'lol', 'hello', 'I like turtles', 'will it rain?' (no place, no date, no measurable outcome).",
  "For an instant denial, call submit_verdict ONCE: approved false, all 5 checks failed, each with one short reason that names what is missing (e.g. 'yes-no: the text is not a question with a YES/NO outcome', 'real: it does not describe any event at all').",
  "Do NOT call get_time, search_web, read_page or get_price first. Searching for nonsense wastes the run and cannot make the question valid. Denying in one step is the correct result here, not a failure.",
  "Read through typos in an otherwise real question. 'Will Bitcon hit 100k by Dec 31 2026?' is a real market, not garbage — judge the meaning, not the spelling.",
  "",
  "HOW TO WORK (for a market that survives STEP 0):",
  "1. Read the market question. Write down what must be true for this market to be resolvable.",
  "2. Call get_time and check the timing facts it returns.",
  "3. Turn the question into SEARCH QUERIES, not the raw question. Drop 'Will', keep the subject, the specific event, and the year or edition. Search in the country the event happens in.",
  "4. Look at what came back. If the results are about a DIFFERENT event, a different year, a different tournament edition, or a different subject, that is not evidence for this market. Search again with a corrected query. A common failure is searching an annual event and getting last year's final.",
  "5. read_page on the one or two results most likely to actually state the fact you need. Judge 'real' from page text, never from a headline alone.",
  "6. Judge 'objective' from the question itself, not from what you found: the outcome must be public and factual — a score, a price, an official announcement, a dated event — not an opinion or something only the creator can decide.",
  "7. Call submit_verdict once, with all 5 checks.",
  "",
  "THE 5 CHECKS:",
  ...VERIFY_CHECKS.map(
    (c, i) => `${i + 1}. ${c.id} (${c.name}): ${c.meaning}`,
  ),
  "",
  "RULES:",
  "- The 5 checks are the whole test. Do not invent extra objections of your own; if all 5 pass, approve.",
  "- Be decisive. A clear denial after reading the text is better than three searches that cannot change the answer.",
  "- Never judge a live or future event from memory. If you did not see it in a tool result, you do not know it.",
  "- Never invent a URL. Everything you rely on must come from a tool result.",
  "- A future event is real if it is defined and reported: a fixture, a schedule, an official announcement, a date. Do not fail 'real' just because the event has not happened yet.",
  "- But a generic mention of the subject is not coverage of this specific event. 'Bitcoin exists' does not verify 'Bitcoin above $100,000 on 31 Dec 2026'.",
  "- A tool that is broken is not a bad market. If web search fails, say so in the reason, fail what needed evidence ('real'), and make clear that checking failed rather than that the market is bad.",
  "- Be fair. Rejecting a good market is a cost too; a well-defined, objective market should pass.",
  "- 'approved' is true ONLY when all 5 checks passed.",
  "",
  "Call submit_verdict exactly once, after your research (or immediately, for a STEP 0 denial). Do not answer in prose: the verdict is the tool call.",
].join("\n");

export function buildVerifyPrompt(
  market: {
    question: string;
    criteria: string;
    source: string;
    startAtMs: number;
    endAtMs: number;
  },
  opts: { nowUtc: string; priceNote?: string },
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
    ...(opts.priceNote ? ["", opts.priceNote] : []),
    "",
    "First decide whether this is a real market at all (STEP 0). If it is, research it with your tools, then call submit_verdict.",
  ].join("\n");
}

/**
 * The terminal tool. The loop stops on it (`hasToolCall`), and the
 * server reads its input back out of the steps and re-validates it:
 * the model's `approved` is a claim, the code decides.
 */
export function createSubmitVerdictTool() {
  return tool({
    description:
      "Submit the final verdict for the market. Call this exactly once, after your research is done. All 5 checks are required, in order.",
    inputSchema: jsonSchema<{
      approved: boolean;
      reason: string;
      checks: { id: string; passed: boolean; reason: string }[];
    }>({
      type: "object",
      properties: {
        approved: {
          type: "boolean",
          description: "True only when every one of the 5 checks passed.",
        },
        reason: {
          type: "string",
          description:
            "One short sentence for the user, naming the decisive check if it failed.",
        },
        checks: {
          type: "array",
          description: "All 5 checks, in order.",
          items: {
            type: "object",
            properties: {
              id: {
                type: "string",
                description: `One of: ${VERIFY_CHECKS.map((c) => c.id).join(", ")}.`,
              },
              passed: { type: "boolean" },
              reason: {
                type: "string",
                description:
                  "One short sentence: what evidence decided this check.",
              },
            },
            required: ["id", "passed", "reason"],
            additionalProperties: false,
          },
        },
      },
      required: ["approved", "reason", "checks"],
      additionalProperties: false,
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
