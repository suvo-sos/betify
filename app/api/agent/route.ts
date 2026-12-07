import { NextResponse } from "next/server";
import { generateText, hasToolCall, isStepCount } from "ai";
import { createOpenAI } from "@ai-sdk/openai";
import { KILO_BASE_URL } from "@/lib/ai-providers";
import { createAgentTools } from "@/lib/agent-tools";
import {
  VERIFY_SYSTEM_PROMPT,
  buildVerifyPrompt,
  createSubmitVerdictTool,
  normalizeVerdict,
} from "@/lib/agent-verify";
import { detectPriceMarket } from "@/lib/coin-price";

/**
 * POST /api/agent — the shared agent engine.
 *
 * A real tool loop, unlike /api/ai (which searches once and makes a
 * single model call): the model chooses its tools, sees the results,
 * and keeps going until it calls `submit_verdict` or runs out of steps.
 *
 * The loop is the AI SDK's multi-step generation:
 *   model -> tool calls -> tool results -> model -> ... -> final answer
 * bounded by `stopWhen` so it can never spin forever.
 *
 * Everything runs server-side: the Kilo key and the Firecrawl key stay
 * on the server, and the loop survives the client closing its socket
 * only insofar as it finishes the step in flight.
 *
 * Response is NDJSON, one event per line, so the client can paint the
 * run as it happens (same idea as /api/ai, richer events):
 *   {"t":"text","d":"..."}                       agent narration
 *   {"t":"tool","d":{"name":"search_web",...}}   a tool is being called
 *   {"t":"result","d":{...}}                     what the tool returned
 *   {"t":"verdict","d":{approved,reason,checks}}
 *   {"t":"error","d":"..."}
 */

/** Free, tool-capable, 1M context. Override with AGENT_MODEL if needed. */
const DEFAULT_MODEL = "nvidia/nemotron-3-ultra-550b-a55b:free";
/** Hard ceiling on loop steps. Enough to search, re-search and read. */
const MAX_STEPS = 12;

type CallLike = { toolCallId: string; toolName: string; input?: unknown };
type ResultLike = { toolCallId: string; toolName: string; output?: unknown };

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

/** A one-line, human-readable summary of a tool result for the trace. */
function summarize(
  name: string,
  input: unknown,
  output: unknown,
): {
  summary: string;
  sources: { title: string; url: string; snippet: string }[];
} {
  const inp = (input ?? {}) as Record<string, unknown>;
  const out = (output ?? {}) as Record<string, unknown>;

  if (name === "search_web") {
    const results = Array.isArray(out.results)
      ? (out.results as Record<string, unknown>[])
      : [];
    if (out.error) {
      return { summary: `Search failed: ${str(out.error)}`, sources: [] };
    }
    const sources = results
      .map((r) => ({
        title: str(r.title),
        url: str(r.url),
        snippet: str(r.snippet).slice(0, 240),
      }))
      .filter((s) => s.url);
    return {
      summary:
        results.length === 0
          ? `No results for "${str(inp.query)}"`
          : `${results.length} result${results.length === 1 ? "" : "s"} for "${str(inp.query)}"`,
      sources,
    };
  }

  if (name === "read_page") {
    if (out.error) {
      return {
        summary: `Could not read ${str(inp.url)}: ${str(out.error)}`,
        sources: [{ title: str(inp.url), url: str(inp.url), snippet: "" }],
      };
    }
    const md = str(out.markdown);
    const title = str(out.title) || str(inp.url);
    return {
      summary: `Read ${title} (${md.length.toLocaleString()} chars${out.truncated ? ", trimmed" : ""})`,
      sources: [{ title, url: str(out.url) || str(inp.url), snippet: "" }],
    };
  }

  if (name === "get_time") {
    return {
      summary: `Now ${str(out.nowUtc)}${
        out.endUtc ? `, ends ${str(out.endUtc)}` : ""
      }`,
      sources: [],
    };
  }

  if (name === "get_price") {
    if (out.error) {
      return { summary: `Price lookup failed: ${str(out.error)}`, sources: [] };
    }
    return {
      summary: `${str(out.symbol)} $${String(out.priceUsd)} at ${str(out.atUtc)} (${str(out.source)})`,
      sources: [],
    };
  }

  return { summary: `${name} finished`, sources: [] };
}

export async function POST(req: Request) {
  const apiKey = process.env.KILO_API_KEY?.trim();
  if (!apiKey) {
    return NextResponse.json(
      { error: "AI is not configured on this server (KILO_API_KEY missing)." },
      { status: 503 },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Bad JSON body." }, { status: 400 });
  }

  const { kind, market } = (body ?? {}) as {
    kind?: unknown;
    market?: unknown;
  };
  if (kind !== "verify") {
    return NextResponse.json(
      { error: "Unknown agent kind. Expected 'verify'." },
      { status: 400 },
    );
  }
  const m = (market ?? {}) as Record<string, unknown>;
  const question = str(m.question).trim();
  const criteria = str(m.criteria).trim();
  const source = str(m.source).trim();
  const startAtMs = Number(m.startAtMs);
  const endAtMs = Number(m.endAtMs);

  if (!question) {
    return NextResponse.json({ error: "Missing question." }, { status: 400 });
  }
  if (!Number.isFinite(startAtMs) || !Number.isFinite(endAtMs) || endAtMs <= 0) {
    return NextResponse.json(
      { error: "Missing or invalid start/end time." },
      { status: 400 },
    );
  }

  const model = createOpenAI({ baseURL: KILO_BASE_URL, apiKey }).chat(
    process.env.AGENT_MODEL?.trim() || DEFAULT_MODEL,
  );

  const tools = {
    ...createAgentTools({
      firecrawlKey: process.env.FIRECRAWL_API_KEY,
      startAtMs,
      endAtMs,
    }),
    submit_verdict: createSubmitVerdictTool(),
  };

  // Deterministic context: the price detector is code, not a model guess.
  // It tells the agent when a price lookup is the decisive evidence.
  const priceMarket = detectPriceMarket(question, criteria);
  const priceNote = priceMarket
    ? `Code detected this as a coin-price market: ${priceMarket.symbol} ${priceMarket.direction} $${priceMarket.thresholdUsd.toLocaleString("en-US")}. Use get_price at the end time, and fail the market only if the price cannot be fetched.`
    : "Code detected this as NOT a coin-price market. Do not call get_price.";

  const prompt = buildVerifyPrompt(
    {
      question,
      criteria,
      source,
      startAtMs,
      endAtMs,
    },
    { nowUtc: new Date().toUTCString(), priceNote },
  );

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const send = (ev: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(ev)}\n`));
        } catch {
          closed = true;
        }
      };

      try {
        const result = await generateText({
          model,
          system: VERIFY_SYSTEM_PROMPT,
          prompt,
          tools,
          temperature: 0.2,
          maxRetries: 1,
          abortSignal: req.signal,
          // The loop: keep going while the model calls tools, stop the
          // moment it files a verdict or the step budget runs out.
          stopWhen: [isStepCount(MAX_STEPS), hasToolCall("submit_verdict")],
          onStepEnd: (step) => {
            const text = str((step as { text?: unknown }).text).trim();
            if (text) send({ t: "text", d: text });

            const calls =
              ((step as { toolCalls?: unknown }).toolCalls as CallLike[]) ?? [];
            const results =
              ((step as { toolResults?: unknown }).toolResults as ResultLike[]) ??
              [];

            for (const call of calls) {
              if (call.toolName === "submit_verdict") continue;
              send({
                t: "tool",
                d: { name: call.toolName, input: call.input ?? {} },
              });
              const hit = results.find((r) => r.toolCallId === call.toolCallId);
              if (!hit) continue;
              const { summary, sources } = summarize(
                call.toolName,
                call.input,
                hit.output,
              );
              send({
                t: "result",
                d: { name: call.toolName, input: call.input ?? {}, summary, sources },
              });
            }
          },
        });

        // Pull the verdict out of the steps. The model's `approved` is a
        // claim; normalizeVerdict recomputes it from the checks.
        const allCalls = (result.steps ?? []).flatMap(
          (s) =>
            (((s as { toolCalls?: unknown }).toolCalls as CallLike[]) ?? []),
        );
        const verdictCall = allCalls.find((c) => c.toolName === "submit_verdict");
        if (!verdictCall) {
          send({
            t: "error",
            d: `The agent stopped without a verdict (after ${result.steps?.length ?? 0} steps). Try again.`,
          });
          return;
        }

        const verdict = normalizeVerdict(verdictCall.input);
        if (!verdict) {
          send({
            t: "error",
            d: "The agent's verdict was not readable. Try again.",
          });
          return;
        }

        // Every URL the model actually saw, deduped, for the audit line.
        const seen = new Set<string>();
        for (const s of result.steps ?? []) {
          for (const r of ((s as { toolResults?: unknown })
            .toolResults as ResultLike[]) ?? []) {
            const out = (r.output ?? {}) as Record<string, unknown>;
            const list = Array.isArray(out.results)
              ? (out.results as Record<string, unknown>[])
              : [];
            for (const item of list) {
              const u = str(item.url);
              if (u) seen.add(u);
            }
            const pageUrl = str(out.url);
            if (pageUrl) seen.add(pageUrl);
          }
        }

        send({
          t: "verdict",
          d: {
            approved: verdict.approved,
            reason: verdict.reason,
            checks: verdict.checks,
            sources: Array.from(seen),
            steps: result.steps?.length ?? 0,
          },
        });
      } catch (err) {
        const msg =
          err instanceof Error && err.message
            ? err.message
            : "The agent run failed.";
        // The client's stop button aborts the request. Not an error.
        if (!(err instanceof Error && err.name === "AbortError")) {
          send({ t: "error", d: msg });
        }
      } finally {
        closed = true;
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
