"use client";

/**
 * Belief → trade parsing for Betify.
 *
 * The LLM (Kilo Gateway free model `kilo-auto/free`, anonymous — no key
 * needed) reads the belief and picks the matching live market + side.
 * If the LLM call fails or returns nothing usable, a keyword matcher
 * runs instead, so the flow never dead-ends.
 */

// Same-origin proxy (app/api/kilo/route.ts): the gateway sends no
// CORS headers, so a browser-side fetch to it is blocked outright.
const KILO_URL = "/api/kilo";
const KILO_MODEL = "kilo-auto/free";

export interface BeliefParse {
  /** Index into the market list passed in, or null when no market fits. */
  marketIndex: number | null;
  marketName: string | null;
  side: "yes" | "no";
  /** 0–1. */
  confidence: number;
  reason: string;
  /** Suggested size in mUSDC (1–25). */
  sizeUsdc: number;
  /** "llm" or "keyword". */
  via: "llm" | "keyword";
}

const YES_WORDS = new Set([
  "up", "rise", "rises", "rising", "win", "wins", "winning", "won",
  "above", "higher", "high", "bull", "bullish", "moon", "yes", "beat",
  "beats", "pass", "passes", "surge", "surges", "climb", "climbs",
  "soar", "pump", "break", "breaks", "reach", "reaches", "hit", "hits",
]);
const NO_WORDS = new Set([
  "down", "fall", "falls", "falling", "lose", "loses", "losing", "lost",
  "below", "lower", "low", "bear", "bearish", "crash", "crashes", "no",
  "miss", "misses", "fail", "fails", "drop", "drops", "dip", "dump",
  "crash", "crashes", "sink", "sinks",
]);
const STOP_WORDS = new Set([
  "the", "a", "an", "will", "would", "can", "could", "should", "is",
  "are", "was", "were", "be", "been", "by", "on", "in", "at", "to",
  "of", "and", "or", "for", "with", "i", "think", "believe", "that",
  "it", "its", "this", "than", "from", "into", "over", "under", "after",
  "before", "when", "if", "so", "my", "we", "you", "he", "she", "they",
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9$%.\s]/g, " ")
    .split(/\s+/)
    .map((t) => t.replace(/^\$+/, "").replace(/[^a-z0-9.]+$/g, ""))
    .filter((t) => t.length > 1 && !STOP_WORDS.has(t));
}

function detectSide(text: string): "yes" | "no" {
  const tokens = tokenize(text);
  let yes = 0;
  let no = 0;
  for (const t of tokens) {
    if (YES_WORDS.has(t)) yes += 1;
    if (NO_WORDS.has(t)) no += 1;
  }
  return no > yes ? "no" : "yes";
}

/** Keyword fallback: score each market name by token overlap with the belief. */
export function keywordMatch(belief: string, marketNames: string[]): BeliefParse {
  const tokens = tokenize(belief);
  let bestIndex: number | null = null;
  let bestScore = 0;
  marketNames.forEach((name, i) => {
    const nameLower = name.toLowerCase();
    const nameTokens = tokenize(name);
    let score = 0;
    for (const t of tokens) {
      if (nameTokens.includes(t)) score += 2;
      else if (nameLower.includes(t)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      bestIndex = i;
    }
  });
  const side = detectSide(belief);
  if (bestIndex === null || bestScore < 2) {
    return {
      marketIndex: null,
      marketName: null,
      side,
      confidence: 0.3,
      reason: "No live market matches that belief closely — you can create it as a new market.",
      sizeUsdc: 5,
      via: "keyword",
    };
  }
  return {
    marketIndex: bestIndex,
    marketName: marketNames[bestIndex],
    side,
    confidence: Math.min(0.5 + bestScore * 0.1, 0.8),
    reason: `Matched ${bestScore} keyword${bestScore === 1 ? "" : "s"} in “${marketNames[bestIndex]}”.`,
    sizeUsdc: 5,
    via: "keyword",
  };
}

async function parseWithKilo(
  belief: string,
  marketNames: string[],
): Promise<BeliefParse | null> {
  const numbered = marketNames.map((n, i) => `${i}: ${n}`).join("\n");
  const system =
    "You turn a plain-English belief into a prediction-market trade. " +
    "Reply with JSON only, no other text: " +
    '{"marketIndex": <number or null>, "side": "yes"|"no", "confidence": <0-1>, "reason": "<one short sentence>", "sizeUsdc": <1-25>}. ' +
    "marketIndex is the index of the live market that best matches the belief, or null if none fits. " +
    "side is YES when the belief says the event happens / price goes up, NO when it says the opposite. " +
    "sizeUsdc is a sensible paper-trade size in mUSDC (default 5).";
  const controller = new AbortController();
  // 60s, not 25s: the free router serves reasoning models and a
  // 4000-token call took ~30s in testing.
  const timer = setTimeout(() => controller.abort(), 60_000);
  try {
    const res = await fetch(KILO_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: KILO_MODEL,
        messages: [
          { role: "system", content: system },
          {
            role: "user",
            content:
              `Belief: "${belief}"\n\nLive markets:\n${numbered}\n\nWhich market, which side?`,
          },
        ],
        temperature: 0.2,
        // 4000, not 1500: the free router serves reasoning models that
        // spend the whole completion budget thinking (reasoning_tokens)
        // and get cut off with finish_reason "length" before writing
        // the parse into `content`. They need room to think AND answer.
        max_tokens: 4000,
      }),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string | null; reasoning?: string | null } }>;
    };
    const message = data.choices?.[0]?.message;
    // Reasoning-model fallback: if `content` is empty, try the
    // `reasoning` field — a parse written there is still a parse.
    const raw = message?.content;
    const text =
      raw && typeof raw === "string" && raw.trim()
        ? raw
        : typeof message?.reasoning === "string" && message.reasoning.trim()
          ? message.reasoning
          : null;
    if (!text) return null;
    const jsonText = text.replace(/```json|```/g, "").trim();
    // The reasoning trace may carry prose around the JSON — pull the
    // first JSON object out instead of parsing the whole reply.
    const jsonMatch = jsonText.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return null;
    const parsed = JSON.parse(jsonMatch[0]) as {
      marketIndex?: unknown;
      side?: unknown;
      confidence?: unknown;
      reason?: unknown;
      sizeUsdc?: unknown;
    };
    const idx =
      typeof parsed.marketIndex === "number" &&
      Number.isInteger(parsed.marketIndex) &&
      parsed.marketIndex >= 0 &&
      parsed.marketIndex < marketNames.length
        ? parsed.marketIndex
        : null;
    const side = parsed.side === "no" ? "no" : "yes";
    const confidence =
      typeof parsed.confidence === "number" && parsed.confidence >= 0 && parsed.confidence <= 1
        ? parsed.confidence
        : 0.6;
    const reason =
      typeof parsed.reason === "string" && parsed.reason.trim()
        ? parsed.reason.trim()
        : "Matched by the agent.";
    const size =
      typeof parsed.sizeUsdc === "number" && parsed.sizeUsdc >= 1 && parsed.sizeUsdc <= 25
        ? Math.round(parsed.sizeUsdc)
        : 5;
    return {
      marketIndex: idx,
      marketName: idx !== null ? marketNames[idx] : null,
      side,
      confidence,
      reason,
      sizeUsdc: size,
      via: "llm",
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Parse a belief against the live market list. Tries the LLM first,
 * falls back to keyword matching — always returns a result.
 */
export async function parseBelief(
  belief: string,
  marketNames: string[],
): Promise<BeliefParse> {
  const llm = await parseWithKilo(belief, marketNames);
  if (llm) return llm;
  return keywordMatch(belief, marketNames);
}
