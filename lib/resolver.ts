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

/**
 * One visible step of a resolver run — the user sees the whole run as a
 * chat thread: what the agent says, the tools it calls, the tool
 * responses (the actual sources), and the final verdict.
 */
export interface ResolverStep {
  kind: "agent" | "tool" | "result" | "verdict" | "check";
  text: string;
  tool?: string;
  query?: string;
  sources?: { title: string; url: string; snippet: string }[];
  /** For "check" steps (Verifier checklist): whether the item passed. */
  passed?: boolean;
}

export type ResolverStepCallback = (step: ResolverStep) => void;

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

export async function resolveMarketWithAI(
  question: string,
  onStep?: ResolverStepCallback,
): Promise<ResolverResult> {
  const emit = (step: ResolverStep) => {
    try {
      onStep?.(step);
    } catch {
      // A broken listener must never break the run.
    }
  };
  emit({
    kind: "agent",
    text: `I will check the outcome of: "${question}"`,
  });
  // Three searches, one credible domain each, sequential — Firecrawl
  // 429s on rapid parallel calls.
  const searches = [
    { query: question, domain: "cnn.com" },
    { query: `${question} result`, domain: "nytimes.com" },
    { query: `${question} official`, domain: "reuters.com" },
  ];
  const seen = new Set<string>();
  const hits: SearchHit[] = [];
  const perDomain: { domain: string; label: string; count: number }[] = [];
  for (const s of searches) {
    const label =
      s.domain === "cnn.com" ? "CNN" : s.domain === "nytimes.com" ? "NYT" : "Reuters";
    emit({
      kind: "tool",
      tool: "web_search",
      query: s.query,
      text: `Searching ${label} (${s.domain}) for "${s.query}"`,
    });
    const found = await searchOnce(s.query, s.domain);
    perDomain.push({ domain: s.domain, label, count: found.length });
    emit({
      kind: "result",
      tool: "web_search",
      query: s.query,
      text:
        found.length > 0
          ? `Found ${found.length} result${found.length === 1 ? "" : "s"} on ${label}`
          : `No results on ${label}`,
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
  // Multi-step verification, as its own visible step: real counts from
  // the searches above — never invented agreement.
  const total = hits.length;
  emit({
    kind: "agent",
    text:
      total === 0
        ? "No sources found — nothing to verify against."
        : `Verifying: found ${total} result${total === 1 ? "" : "s"} across ${perDomain
            .map((d) => `${d.label} (${d.count})`)
            .join(", ")} — checking they agree on the outcome…`,
  });
  if (hits.length === 0) {
    emit({
      kind: "verdict",
      text: "Cancelled — Resolver could not verify the outcome.",
    });
    return FALLBACK;
  }

  const context = hits
    .slice(0, 12)
    .map(
      (h, i) =>
        `[${i + 1}] ${h.title}\n${h.snippet.slice(0, 400)}\nSource: ${h.url}`
    )
    .join("\n\n");

  const controller = new AbortController();
  // 60s, not 25s: the free router serves reasoning models and a
  // 4000-token call took ~30s in testing.
  const timer = setTimeout(() => controller.abort(), 60_000);
  const fail = (result: ResolverResult): ResolverResult => {
    emit({
      kind: "verdict",
      text: `Cancelled — ${result.reason}`,
    });
    return result;
  };
  emit({
    kind: "agent",
    text: "Weighing the evidence from the sources to declare the winner…",
  });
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
    if (!res.ok) return fail({ ...FALLBACK, sources });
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
    if (!text) return fail({ ...FALLBACK, sources });
    // Defensive parse: strip fences, then find the first JSON object.
    const cleaned = text.replace(/```json|```/g, "").trim();
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (!match) return fail({ ...FALLBACK, sources });
    const parsed = JSON.parse(match[0]) as {
      verdict?: unknown;
      reason?: unknown;
    };
    if (
      parsed.verdict !== "yes" &&
      parsed.verdict !== "no" &&
      parsed.verdict !== "cancel"
    ) {
      return fail({ ...FALLBACK, sources });
    }
    const reason =
      typeof parsed.reason === "string" && parsed.reason.trim()
        ? parsed.reason.trim()
        : parsed.verdict === "cancel"
          ? "No clear outcome in the sources."
          : `Sources agree: ${parsed.verdict === "yes" ? "YES" : "NO"} won.`;
    emit({
      kind: "verdict",
      text:
        parsed.verdict === "yes"
          ? `YES won — ${reason}`
          : parsed.verdict === "no"
            ? `NO won — ${reason}`
            : `Cancelled — ${reason}`,
    });
    return { verdict: parsed.verdict, reason, sources };
  } catch {
    return fail({ ...FALLBACK, sources });
  } finally {
    clearTimeout(timer);
  }
}
