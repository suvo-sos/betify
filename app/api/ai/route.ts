import { NextResponse } from "next/server";
import { streamText, type ModelMessage } from "ai";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { createOpenAI } from "@ai-sdk/openai";
import { KILO_BASE_URL, isKiloModel, stripKiloPrefix } from "@/lib/ai-providers";
import { getAgent } from "@/lib/ai-agents";

type ChatMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

// --- Web search (Firecrawl v2, server-side) ---
// The assistant answers prediction questions from fresh web evidence,
// not from memory: before the model is called, the user's latest
// question is searched and the results are injected into the system
// prompt as evidence the model must use. Search-then-answer only —
// no multi-turn tool loop, so the answer always comes back in one
// pass. The Firecrawl key is a Worker secret; the browser never
// sees it. Same v2 shape as /api/resolve/search (data.data.web).

type SearchHit = { title: string; url: string; snippet: string };

function withTimeout(ms: number): { signal: AbortSignal; clear: () => void } {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  return { signal: c.signal, clear: () => clearTimeout(t) };
}

async function searchOnce(query: string, key: string): Promise<SearchHit[]> {
  const { signal, clear } = withTimeout(10_000);
  try {
    const res = await fetch("https://api.firecrawl.dev/v2/search", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({ query, limit: 5, sources: ["web"] }),
      signal,
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      data?: { web?: unknown[] } | unknown[];
    };
    const items = Array.isArray(data.data)
      ? data.data
      : Array.isArray(data.data?.web)
        ? data.data.web
        : [];
    return items
      .map((it) => {
        const o = it as Record<string, unknown>;
        return {
          title: typeof o.title === "string" ? o.title : "",
          url: typeof o.url === "string" ? o.url : "",
          snippet:
            typeof o.description === "string"
              ? o.description
              : typeof o.markdown === "string"
                ? o.markdown
                : "",
        };
      })
      .filter((r) => r.url && r.title);
  } catch {
    return [];
  } finally {
    clear();
  }
}

// Three searches, sequential — Firecrawl 429s on rapid parallel calls:
// the question itself, a recent-news angle, and an odds angle (what
// prediction markets currently think). Deduped by URL, capped at 12.
async function searchForQuestion(question: string): Promise<{
  ok: boolean;
  hits: SearchHit[];
  reason?: string;
}> {
  const key = process.env.FIRECRAWL_API_KEY;
  if (!key) {
    return { ok: false, hits: [], reason: "Web search is not set up on the server." };
  }
  const queries = [question, `${question} news`, `${question} odds`];
  const seen = new Set<string>();
  const hits: SearchHit[] = [];
  for (const q of queries) {
    const found = await searchOnce(q, key);
    for (const h of found) {
      const k = h.url.toLowerCase().replace(/\/$/, "");
      if (seen.has(k)) continue;
      seen.add(k);
      hits.push(h);
    }
    if (hits.length >= 12) break;
  }
  if (hits.length === 0) {
    return { ok: false, hits: [], reason: "Web search found nothing about this question." };
  }
  return { ok: true, hits: hits.slice(0, 12) };
}

export async function POST(req: Request) {
  let body: {
    messages?: ChatMessage[];
    agent?: string;
    maxTokens?: number;
    effort?: string;
  } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  // The model is fixed server-side (env override or the free default).
  // Which provider serves it: "kilo/..." ids go to Kilo Gateway,
  // everything else to OpenRouter. Keys come from Worker secrets only.
  const model = process.env.OPENROUTER_MODEL || "openrouter/free";
  const kilo = isKiloModel(model);
  const apiKey = kilo ? process.env.KILO_API_KEY : process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      {
        error: kilo
          ? "Missing KILO_API_KEY Worker secret."
          : "Missing OPENROUTER_API_KEY. Add it to .env.local.",
      },
      { status: 500 },
    );
  }

  const messages = Array.isArray(body.messages) ? body.messages : [];
  if (messages.length === 0) {
    return NextResponse.json({ error: "messages are required" }, { status: 400 });
  }

  // The effort selector (Low / Medium / High) is reasoning effort for
  // models that support it; others ignore it harmlessly. OpenRouter takes
  // it as providerOptions.openrouter.reasoning.
  const effort = typeof body.effort === "string" ? body.effort.trim().toLowerCase() : "";
  const reasoningEffort =
    effort === "low" || effort === "medium" || effort === "high" ? effort : undefined;
  // Each AI task runs as its own agent with its own system prompt.
  const agent = getAgent(typeof body.agent === "string" ? body.agent : undefined);

  // The search pass: the latest user message is the question. An
  // attached news article rides along after "[Attached news]" — it is
  // context for the model, not part of the search query. Trivial
  // messages (hi, thanks) need no search.
  const lastUser = [...messages].reverse().find((m) => m.role === "user");
  const question = (lastUser?.content.split("\n\n[Attached news]")[0] ?? "").trim();
  let evidence = "";
  if (question.length >= 10) {
    const searched = await searchForQuestion(question);
    evidence = searched.ok
      ? "Web search results for the user's latest question — use these as your evidence. Only use these facts for anything about the live event, and cite the source URLs:\n\n" +
        searched.hits
          .map((h, i) => `[${i + 1}] ${h.title}\n${h.snippet.slice(0, 400)}\nSource: ${h.url}`)
          .join("\n\n")
      : `Web search could not check this question (${searched.reason}). Say so plainly and do not guess facts about the live event.`;
  }
  const systemPrompt = evidence ? `${agent.systemPrompt}\n\n${evidence}` : agent.systemPrompt;

  // The client only sends user/assistant messages. The system prompt goes
  // through the `system` option; the last 20 messages are the window.
  const modelMessages: ModelMessage[] = messages
    .filter((m): m is { role: "user" | "assistant"; content: string } => m.role === "user" || m.role === "assistant")
    .slice(-20)
    .map((m) => ({ role: m.role, content: m.content }));

  // A provider instance per request. Kilo Gateway is OpenAI-compatible,
  // so it goes through createOpenAI with the gateway base URL; the
  // "kilo/" prefix is stripped before the model ID is sent. OpenRouter
  // keeps its own provider with the X-Title / HTTP-Referer headers.
  const chatModel = kilo
    ? createOpenAI({ baseURL: KILO_BASE_URL, apiKey }).chat(stripKiloPrefix(model))
    : createOpenRouter({
        apiKey,
        appName: "Betify",
        appUrl: process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000",
      }).chat(model);

  // One model call, streamed from the first token — the search already
  // ran above, so there is no tool loop.
  let result;
  try {
    result = streamText({
      model: chatModel,
      system: systemPrompt,
      messages: modelMessages,
      temperature: agent.temperature,
      ...(typeof body.maxTokens === "number" && body.maxTokens > 0 ? { maxOutputTokens: body.maxTokens } : {}),
      // Reasoning effort is an OpenRouter-only option; Kilo ignores it.
      ...(reasoningEffort && !kilo
        ? { providerOptions: { openrouter: { reasoning: { effort: reasoningEffort } } } }
        : {}),
      // The client's stop button aborts the fetch; forward that to the
      // model call so the upstream request is cancelled too.
      abortSignal: req.signal,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "AI request failed";
    return NextResponse.json({ error: msg }, { status: 500 });
  }

  // NDJSON event stream (one JSON object per line; Content-Type stays
  // text/plain): text deltas plus errors.
  //   {"t":"text","d":"..."}  — a text delta, append to the reply
  //   {"t":"error","d":"..."} — the generation failed
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (ev: unknown) => {
        controller.enqueue(encoder.encode(`${JSON.stringify(ev)}\n`));
      };
      try {
        for await (const part of result.fullStream) {
          if (part.type === "text-delta") {
            send({ t: "text", d: part.text });
          } else if (part.type === "abort") {
            break;
          } else if (part.type === "error") {
            const msg = part.error instanceof Error ? part.error.message : "AI request failed.";
            send({ t: "error", d: msg });
          }
        }
      } catch (err) {
        // The client's stop button aborts the request — not an error,
        // just close the stream; the client keeps the partial reply.
        if (!(err instanceof Error && err.name === "AbortError")) {
          const msg = err instanceof Error ? err.message : "AI request failed.";
          try {
            send({ t: "error", d: msg });
          } catch {
            // controller already closed
          }
        }
      } finally {
        try {
          controller.close();
        } catch {
          // already closed
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-cache",
    },
  });
}
