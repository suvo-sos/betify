"use client";

/**
 * Resolver — the AI that declares the winner of an expired prediction
 * market, automatically, with no human involved (so no rigging).
 *
 * Suvo's design: search the web 3 times across top credible sources
 * (CNN, New York Times, Reuters), get a decision, and declare YES or
 * NO. If the sources disagree, are contested, or give no clear answer,
 * declare CANCELLATION — everyone gets their money back.
 *
 * Search goes through the server route /api/resolve/search (Firecrawl
 * key is a Worker secret, never in the browser). The verdict comes from
 * the Kilo Gateway free model (`kilo-auto/free`, anonymous — no key),
 * same as the belief agent and the gatekeeper. On any failure it fails
 * to CANCEL — the resolver never guesses a winner.
 */

const KILO_URL = "https://ai-gateway.kilo.ai/api/v1/chat/completions";
const KILO_MODEL = "kilo-auto/free";

export type ResolverVerdict = "yes" | "no" | "cancel";

export interface ResolverResult {
  verdict: ResolverVerdict;
  reason: string;
  sources: string[];
}

const FALLBACK: ResolverResult = {
  verdict: "cancel",
  reason: "Resolver could not verify the outcome.",
  sources: [],
};

type SearchHit = { title: string; url: string; snippet: string };

const SYSTEM_PROMPT =
  "You are the resolver for a YES/NO prediction market. A market has ended and you must decide its outcome from the web search results. " +
  "Reply YES if the sources clearly agree the event happened, NO if they clearly agree it did not happen. " +
  "Reply CANCEL if the sources disagree with each other, the result is contested or disputed, or there is no clear answer in the sources. " +
  "Never guess a winner — when in doubt, CANCEL. " +
  'Reply with JSON only, no other text: {"verdict": "yes"|"no"|"cancel", "reason": "<one short sentence>"}.\n\n' +
  "Three credible sources were searched (CNN, New York Times, Reuters). If only one source speaks and it is clear, that is enough for YES or NO.";

async function searchOnce(query: string, domain: string): Promise<SearchHit[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch("/api/resolve/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query, domain }),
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

export async function resolveMarketWithAI(question: string): Promise<ResolverResult> {
  // Three searches, one credible domain each, sequential — Firecrawl
  // 429s on rapid parallel calls.
  const searches = [
    { query: question, domain: "cnn.com" },
    { query: `${question} result`, domain: "nytimes.com" },
    { query: `${question} official`, domain: "reuters.com" },
  ];
  const seen = new Set<string>();
  const hits: SearchHit[] = [];
  for (const s of searches) {
    const found = await searchOnce(s.query, s.domain);
    for (const h of found) {
      const key = h.url.toLowerCase().replace(/\/$/, "");
      if (seen.has(key)) continue;
      seen.add(key);
      hits.push(h);
    }
  }
  const sources = hits.map((h) => h.url);
  if (hits.length === 0) return FALLBACK;

  const context = hits
    .slice(0, 12)
    .map(
      (h, i) =>
        `[${i + 1}] ${h.title}\n${h.snippet.slice(0, 400)}\nSource: ${h.url}`
    )
    .join("\n\n");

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
            content: `Market question: "${question}"\n\nSearch results:\n${context}\n\nDecide the outcome.`,
          },
        ],
        temperature: 0.2,
        max_tokens: 200,
      }),
      signal: controller.signal,
    });
    if (!res.ok) return { ...FALLBACK, sources };
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string | null } }>;
    };
    const raw = data.choices?.[0]?.message?.content;
    if (!raw || typeof raw !== "string") return { ...FALLBACK, sources };
    // Defensive parse: strip fences, then find the first JSON object.
    const cleaned = raw.replace(/```json|```/g, "").trim();
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (!match) return { ...FALLBACK, sources };
    const parsed = JSON.parse(match[0]) as {
      verdict?: unknown;
      reason?: unknown;
    };
    if (
      parsed.verdict !== "yes" &&
      parsed.verdict !== "no" &&
      parsed.verdict !== "cancel"
    ) {
      return { ...FALLBACK, sources };
    }
    const reason =
      typeof parsed.reason === "string" && parsed.reason.trim()
        ? parsed.reason.trim()
        : parsed.verdict === "cancel"
          ? "No clear outcome in the sources."
          : `Sources agree: ${parsed.verdict === "yes" ? "YES" : "NO"} won.`;
    return { verdict: parsed.verdict, reason, sources };
  } catch {
    return { ...FALLBACK, sources };
  } finally {
    clearTimeout(timer);
  }
}
