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

const KILO_URL = "https://ai-gateway.kilo.ai/api/v1/chat/completions";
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
  const timer = setTimeout(() => controller.abort(), 25_000);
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
        max_tokens: 200,
      }),
      signal: controller.signal,
    });
    if (!res.ok) return FALLBACK;
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string | null } }>;
    };
    const raw = data.choices?.[0]?.message?.content;
    if (!raw || typeof raw !== "string") return FALLBACK;
    // Defensive parse: strip fences, then find the first JSON object.
    const cleaned = raw.replace(/```json|```/g, "").trim();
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
