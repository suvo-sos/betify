"use client";

/**
 * Gatekeeper — the independent AI that reads a prediction BEFORE it goes
 * on-chain as a market.
 *
 * Suvo's rule: a market only launches when the question has one clear
 * YES/NO outcome a credible source could verify. Vague questions, wars
 * with no defined end or winner, and subjective opinions with no
 * measurable result are rejected. Uses the Kilo Gateway free model
 * (`kilo-auto/free`, anonymous — no key needed), same as the belief
 * agent. On any failure it fails CLOSED (rejects) — a market is never
 * auto-approved because the check broke.
 */

// Same-origin proxy (app/api/kilo/route.ts): the gateway sends no
// CORS headers, so a browser-side fetch to it is blocked outright.
const KILO_URL = "/api/kilo";
const KILO_MODEL = "kilo-auto/free";

export interface GatekeeperVerdict {
  approved: boolean;
  reason: string;
}

const FALLBACK: GatekeeperVerdict = {
  approved: false,
  reason: "Gatekeeper could not check this market — try again.",
};

const SYSTEM_PROMPT =
  "You are a strict gatekeeper for a prediction market. A user wants to create a YES/NO market from a question. " +
  "Approve ONLY if the question has ONE clear YES/NO outcome that a credible public source (news, official data, a price feed) could verify by the market's end date. " +
  "Reject if the question is vague, has no clear winner or loser, is about a war or conflict with no defined end or winner, is a subjective opinion with no measurable result, or has no timeframe or verifiable event. " +
  'Reply with JSON only, no other text: {"approved": true/false, "reason": "<one short sentence>"}.';

export async function gatekeepMarket(question: string): Promise<GatekeeperVerdict> {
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
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: `Question: "${question}"\n\nApprove or reject?` },
        ],
        temperature: 0.2,
        // 4000, not 1500: the free router serves reasoning models that
        // spend the whole completion budget thinking (reasoning_tokens)
        // and get cut off with finish_reason "length" before writing
        // the verdict into `content`. 1500 was measured not enough —
        // the model burned it all on reasoning. They need room to
        // think AND answer.
        max_tokens: 4000,
      }),
      signal: controller.signal,
    });
    if (!res.ok) return FALLBACK;
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string | null; reasoning?: string | null } }>;
    };
    const message = data.choices?.[0]?.message;
    // Reasoning-model fallback: if `content` is empty, try the
    // `reasoning` field — a verdict written there is still a verdict.
    const raw = message?.content;
    const text =
      raw && typeof raw === "string" && raw.trim()
        ? raw
        : typeof message?.reasoning === "string" && message.reasoning.trim()
          ? message.reasoning
          : null;
    if (!text) return FALLBACK;
    // Defensive parse: strip fences, then find the first JSON object.
    const cleaned = text.replace(/```json|```/g, "").trim();
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (!match) return FALLBACK;
    const parsed = JSON.parse(match[0]) as {
      approved?: unknown;
      reason?: unknown;
    };
    if (typeof parsed.approved !== "boolean") return FALLBACK;
    const reason =
      typeof parsed.reason === "string" && parsed.reason.trim()
        ? parsed.reason.trim()
        : parsed.approved
          ? "Clear, verifiable YES/NO outcome."
          : "Not a clear, verifiable YES/NO market.";
    return { approved: parsed.approved, reason };
  } catch {
    return FALLBACK;
  } finally {
    clearTimeout(timer);
  }
}
