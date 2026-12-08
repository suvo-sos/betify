import { NextResponse } from "next/server";
import {
  convertToModelMessages,
  isStepCount,
  jsonSchema,
  smoothStream,
  streamText,
  tool,
  type UIMessage,
} from "ai";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { createOpenAI } from "@ai-sdk/openai";
import { KILO_BASE_URL, isKiloModel, stripKiloPrefix } from "@/lib/ai-providers";
import { getAgent } from "@/lib/ai-agents";
import { searchWeb, type WebSearchResult } from "@/lib/web-search";

// --- Web search tool ---
// The model gets one tool: web_search. It decides when it needs fresh
// facts — greetings and how-Betify-works questions cost no search, a
// live event does. The route runs the search, streams the tool call +
// result to the client (rendered as an AI Elements Tool card), then the
// model writes the answer from that evidence. Keys stay server-side.

type WebSearchInput = { query: string };
type WebSearchOutput = {
  query: string;
  results: Array<{
    title: string;
    url: string;
    snippet: string;
    source: WebSearchResult["source"];
    publishedAt?: string | null;
  }>;
  note?: string;
};

const webSearchTool = tool({
  description:
    "Search the live web for current facts about a prediction market question: news, scores, prices, polls, statements, or anything happening now. " +
    "Call it when the answer depends on up-to-date information. Do not call it for greetings, questions about how Betify works, or stable facts you already know. " +
    "Use a short, focused query (the event, team, person or market) and cite the returned source URLs in your reply.",
  inputSchema: jsonSchema<WebSearchInput>({
    type: "object",
    properties: {
      query: {
        type: "string",
        description:
          "A short, focused web search query, e.g. 'India vs Australia 3rd ODI result' or 'US government shutdown deadline news'.",
      },
    },
    required: ["query"],
    additionalProperties: false,
  }),
  execute: async ({ query }): Promise<WebSearchOutput> => {
    const results = await searchWeb(query, process.env, {
      perProvider: 4,
      maxResults: 8,
    });
    if (results.length === 0) {
      return {
        query,
        results: [],
        note: "Web search returned no results (no provider key configured, or nothing matched).",
      };
    }
    return {
      query,
      results: results.map((r) => ({
        title: r.title,
        url: r.url,
        snippet: r.snippet.slice(0, 500),
        source: r.source,
        publishedAt: r.publishedAt ?? null,
      })),
    };
  },
});

export async function POST(req: Request) {
  let body: {
    messages?: UIMessage[];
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
  const model = process.env.OPENROUTER_MODEL || "kilo/kilo-auto/free";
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
  const systemPrompt = `${agent.systemPrompt}\n\nToday's date is ${new Date()
    .toISOString()
    .slice(0, 10)} (UTC). Decide for yourself whether the question needs a web search; if it does, call web_search before answering.`;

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

  // Convert UI messages (parts) to model messages for the AI SDK.
  const modelMessages = await convertToModelMessages(messages.slice(-20));

  // Multi-step: the model may call web_search, get the result, and then
  // answer. Capped so a confused model cannot loop searches forever.
  try {
    const result = streamText({
      model: chatModel,
      system: systemPrompt,
      messages: modelMessages,
      tools: { web_search: webSearchTool },
      stopWhen: isStepCount(4),
      // The free router can deliver a whole paragraph in one SSE delta.
      // Re-chunk text word by word so the reply visibly streams into the
      // chat instead of appearing all at once after the first token.
      experimental_transform: smoothStream({
        chunking: "word",
        delayInMs: 12,
      }),
      temperature: agent.temperature,
      ...(typeof body.maxTokens === "number" && body.maxTokens > 0
        ? { maxOutputTokens: body.maxTokens }
        : {}),
      // Reasoning effort is an OpenRouter-only option; Kilo ignores it.
      ...(reasoningEffort && !kilo
        ? { providerOptions: { openrouter: { reasoning: { effort: reasoningEffort } } } }
        : {}),
      // The client's stop button aborts the fetch; forward that to the
      // model call so the upstream request is cancelled too.
      abortSignal: req.signal,
    });

    // AI SDK UI message stream (SSE): text deltas AND tool parts —
    // consumed by useChat on the client.
    return result.toUIMessageStreamResponse();
  } catch (err) {
    const msg = err instanceof Error ? err.message : "AI request failed";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
