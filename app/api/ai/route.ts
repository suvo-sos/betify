import { NextResponse } from "next/server";
import {
  stepCountIs,
  streamText,
  tool,
  type ModelMessage,
} from "ai";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { createOpenAI } from "@ai-sdk/openai";
import { KILO_BASE_URL, isKiloModel, stripKiloPrefix } from "@/lib/ai-providers";
import { z } from "zod";
import { getAgent } from "@/lib/ai-agents";
import { getTools, type ToolContext } from "@/lib/ai-tools";
import { configuredProviders, type SearchProvider } from "@/lib/web-search";
import { getDb } from "@/lib/d1";
import { getKnowledgeSnapshot } from "@/lib/agent-knowledge";

type ChatMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

// The tool loop stops after 7 steps (tool rounds). The snapshot injected
// below already carries the user's workspace, so most turns need no
// knowledge tool at all; 10 leaves room for a full analysis — several
// tools in parallel plus a web search — in one turn. The SDK's default
// is 1 step, which would never run a tool, so this must stay explicit.
const MAX_STEPS = 10;

const TOOLS_INSTRUCTION =
  "Tool rules — follow them on every turn, they are not optional:\n" +
  "- Price or stats question → call get_stock_quote for that symbol first, then answer from what it returns. Never quote a price from memory.\n" +
  "- News question → call get_stock_news for that symbol first, then summarize only what it returns.\n" +
  "- Chart / technical-analysis question → call get_chart_analysis for that symbol first, then base your read on its SMA/RSI/MACD/Bollinger figures.\n" +
  "- Financials / revenue / profit / debt / cash question → call get_stock_financials first.\n" +
  "- Cheap or expensive / analyst targets / dividend question → call get_stock_valuation first.\n" +
  "- Earnings / EPS / next report question → call get_stock_earnings first.\n" +
  "- How a stock compares to competitors → call get_stock_peers first.\n" +
  "- SEC filings / annual or quarterly report (US stocks only) → call get_sec_filings first.\n" +
  "- Full analysis / deep dive / 'analyze this stock' → call analyze_stock once: it pulls price, financials, valuation, earnings, chart, news and peers together. For a single fact, use the matching single tool instead.\n" +
  "- Question about the user's own canvas, chart, saved stocks or paper account → the knowledge directory below already lists them; call get_canvas, get_chart_state, get_saved_stocks or get_paper_account when you need a fresh read.\n" +
  "- Anything needing current info beyond the tools → use web_search, and cite the source URLs from its results.\n" +
  "- If a tool says data is unavailable, say so — never invent numbers, prices or facts to fill the gap.";

export async function POST(req: Request) {
  let body: {
    messages?: ChatMessage[];
    model?: string;
    agent?: string;
    apiKey?: string;
    kiloApiKey?: string;
    maxTokens?: number;
    effort?: string;
    searchProviders?: string[];
  } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const requested = typeof body.model === "string" ? body.model.trim() : "";
  const model = requested || process.env.OPENROUTER_MODEL || "openrouter/free";
  // Which provider serves this model: "kilo/..." ids go to Kilo Gateway,
  // everything else to OpenRouter. A key saved in Settings (this device)
  // wins over the server key for that provider.
  const kilo = isKiloModel(model);
  const apiKey = kilo
    ? (typeof body.kiloApiKey === "string" && body.kiloApiKey.trim()) || process.env.KILO_API_KEY
    : (typeof body.apiKey === "string" && body.apiKey.trim()) || process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      {
        error: kilo
          ? "Missing Kilo Gateway key. Save one in Settings > API, or set the KILO_API_KEY Worker secret."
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
  // it as providerOptions.openrouter.reasoning — the same
  // `reasoning: { effort }` the old raw request body sent.
  const effort = typeof body.effort === "string" ? body.effort.trim().toLowerCase() : "";
  const reasoningEffort =
    effort === "low" || effort === "medium" || effort === "high" ? effort : undefined;
  // Each AI task runs as its own agent with its own system prompt.
  const agent = getAgent(typeof body.agent === "string" ? body.agent : undefined);

  // Web search keys live on the server (Worker secrets) — the app runs
  // with your keys, nothing to paste. The client only picks which
  // provider(s) to use.
  const toolEnv: Record<string, string | undefined> = {
    FIRECRAWL_API_KEY: process.env.FIRECRAWL_API_KEY,
    EXA_API_KEY: process.env.EXA_API_KEY,
    CONTEXT_DEV_API_KEY: process.env.CONTEXT_DEV_API_KEY,
  };
  const wanted = Array.isArray(body.searchProviders)
    ? body.searchProviders.filter(
        (p): p is SearchProvider => p === "firecrawl" || p === "exa" || p === "context",
      )
    : undefined;
  const toolCtx: ToolContext = { env: toolEnv, providers: wanted, db: getDb() };
  const tools = getTools({ hasWebSearch: configuredProviders(toolEnv).length > 0 });

  // The agent's knowledge directory: the user's live canvas, chart, saved
  // stocks and paper trading account, read from D1 and injected into
  // every system prompt so the agent knows the workspace without
  // spending a tool call on it.
  const knowledge = await getKnowledgeSnapshot(toolCtx.db ?? null);
  const systemPrompt =
    tools.length > 0
      ? `${agent.systemPrompt}\n\n${TOOLS_INSTRUCTION}${knowledge ? `\n\n${knowledge}` : ""}`
      : agent.systemPrompt;

  // The AI SDK tools, built from the registry entries so the description
  // and the execute logic stay in one place (lib/ai-tools.ts).
  // web_search takes a query; any tool whose schema has a symbol takes a
  // symbol (+ optional range); the knowledge tools take no arguments.
  // Typed loosely here on purpose: each tool() call above is fully
  // type-checked on its own; this is only the container.
  const sdkTools: Record<string, any> = {};
  for (const t of tools) {
    const name = t.definition.function.name;
    const params = t.definition.function.parameters as {
      properties?: Record<string, unknown>;
    };
    const hasSymbol = !!params.properties && "symbol" in params.properties;
    if (name === "web_search") {
      sdkTools[name] = tool({
        description: t.definition.function.description,
        inputSchema: z.object({
          query: z.string().describe("The search query, phrased as a clear question or keywords."),
        }),
        execute: async ({ query }: { query: string }) => t.execute({ query }, toolCtx),
      });
    } else if (hasSymbol) {
      sdkTools[name] = tool({
        description: t.definition.function.description,
        inputSchema: z.object({
          symbol: z.string().describe("The stock ticker symbol, e.g. RELIANCE.NS, TCS.NS, AAPL."),
          range: z
            .string()
            .optional()
            .describe("Chart range for get_chart_analysis only (1y by default)."),
        }),
        execute: async ({ symbol, range }: { symbol: string; range?: string }) =>
          t.execute({ symbol, range }, toolCtx),
      });
    } else {
      sdkTools[name] = tool({
        description: t.definition.function.description,
        inputSchema: z.object({}),
        execute: async () => t.execute({}, toolCtx),
      });
    }
  }
  const hasSdkTools = Object.keys(sdkTools).length > 0;

  // The client only sends user/assistant messages. The system prompt goes
  // through the `system` option; the last 20 messages are the window.
  const modelMessages: ModelMessage[] = messages
    .filter((m): m is { role: "user" | "assistant"; content: string } => m.role === "user" || m.role === "assistant")
    .slice(-20)
    .map((m) => ({ role: m.role, content: m.content }));

  // A provider instance per request, so the per-device key (when set) is
  // the one that authenticates. Kilo Gateway is OpenAI-compatible, so it
  // goes through createOpenAI with the gateway base URL; the "kilo/"
  // prefix is stripped before the model ID is sent. OpenRouter keeps its
  // own provider with the X-Title / HTTP-Referer headers the old raw
  // calls sent.
  const chatModel = kilo
    ? createOpenAI({ baseURL: KILO_BASE_URL, apiKey }).chat(stripKiloPrefix(model))
    : createOpenRouter({
        apiKey,
        appName: "Stock Canvas",
        appUrl: process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000",
      }).chat(model);

  // streamText streams text from the first token, through tool calls, to
  // the final answer — unlike the old loop, whose tool rounds were silent
  // non-streaming calls and only the final answer streamed.
  let result;
  try {
    result = streamText({
      model: chatModel,
      system: systemPrompt,
      messages: modelMessages,
      temperature: agent.temperature,
      ...(typeof body.maxTokens === "number" && body.maxTokens > 0 ? { maxOutputTokens: body.maxTokens } : {}),
      ...(hasSdkTools ? { tools: sdkTools } : {}),
      stopWhen: stepCountIs(MAX_STEPS),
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
  // text/plain): text deltas plus tool activity, so the client can show
  // tool use live instead of only seeing text.
  //   {"t":"text","d":"..."}           — a text delta, append to the reply
  //   {"t":"tool","id","name","query"}  — a tool call started
  //   {"t":"tool-done","id","name"}     — that tool call finished
  //   {"t":"error","d":"..."}          — the generation failed
  // Built from result.fullStream, which yields text-delta, tool-call,
  // tool-result / tool-error and error parts as the model works.
  const encoder = new TextEncoder();
  const toolQuery = (input: unknown): string => {
    if (input && typeof input === "object") {
      if ("query" in input) {
        const q = (input as { query?: unknown }).query;
        if (typeof q === "string") return q;
      }
      if ("symbol" in input) {
        const s = (input as { symbol?: unknown }).symbol;
        if (typeof s === "string") return s;
      }
    }
    return "";
  };
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (ev: unknown) => {
        controller.enqueue(encoder.encode(`${JSON.stringify(ev)}\n`));
      };
      try {
        for await (const part of result.fullStream) {
          if (part.type === "text-delta") {
            send({ t: "text", d: part.text });
          } else if (part.type === "tool-call") {
            send({ t: "tool", id: part.toolCallId, name: part.toolName, query: toolQuery(part.input) });
          } else if (part.type === "tool-result" || part.type === "tool-error") {
            send({ t: "tool-done", id: part.toolCallId, name: part.toolName });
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
