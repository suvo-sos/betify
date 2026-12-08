import { NextResponse } from "next/server";
import { generateText, hasToolCall, isStepCount, type LanguageModel, type ToolSet } from "ai";
import { createOpenAI } from "@ai-sdk/openai";
import { KILO_BASE_URL } from "@/lib/ai-providers";
import { createAgentTools } from "@/lib/agent-tools";
import {
  VERIFY_SYSTEM_PROMPT,
  buildVerifyPrompt,
  createSubmitVerdictTool,
  normalizeVerdict,
} from "@/lib/agent-verify";
import { routeVerification, type RouteDecision } from "@/lib/agent-router";
import { VERIFY_CHECKS, type VerifyCheck } from "@/lib/verify-checks";
import {
  RESOLVE_SYSTEM_PROMPT,
  buildResolvePrompt,
  createSubmitResolveTool,
  normalizeResolveVerdict,
  type ResolveVerdictResult,
} from "@/lib/agent-resolve";
import {
  routeResolution,
  type ResolveRouteDecision,
} from "@/lib/agent-resolve-router";

/**
 * POST /api/agent — the Verify agent.
 *
 * The old loop let the model search first and think later: a price
 * question burned ~90s of web searches it never needed, and the
 * model could simply decide not to look at the DB.
 *
 * The flow now is router-first:
 *
 *   1. ROUTER (pure code, no model): classifies the question as
 *      price / news / reject. A reject ends here — 0 tool calls,
 *      0 model calls, the verdict is emitted straight from code.
 *   2. EVIDENCE (code, parallel): the router's evidence calls run
 *      together — get_price at the end time for price questions,
 *      one code-built web search for news questions, and the
 *      existing-markets DB check on both. The judge never re-runs
 *      them: a per-request dedup cache makes a second call free.
 *   3. JUDGE (one model call, 8 steps max): generateText with the
 *      evidence in the prompt and only the tools the route allows —
 *      the price route never receives search_web / read_page at all,
 *      so it cannot search. It files one structured verdict (zod
 *      schema) via submit_verdict; normalizeVerdict recomputes
 *      `approved` from the 5 checks server-side.
 *
 * Models are free only. Kilo's anonymous free router is the default
 * (no key needed — same as /api/kilo); AGENT_MODEL overrides the
 * model id. Groq (gpt-oss-120b) and Gemini (Flash-Lite) are tried
 * next, but ONLY when their keys are set — an unset key simply
 * skips that candidate. Never any paid model, never a hardcoded key.
 *
 * Response is NDJSON, one event per line, so the client can paint
 * the run as it happens:
 *   {"t":"text","d":"..."}                       router / agent narration
 *   {"t":"tool","d":{"name":"search_web",...}}   a tool is being called
 *   {"t":"result","d":{...}}                     what the tool returned
 *   {"t":"verdict","d":{approved,reason,checks}}
 *   {"t":"error","d":"..."}
 */

/** Free, tool-call-optimized, fast. Override with AGENT_MODEL if needed.
 *  Timed Dec 8 on the Kilo anonymous router: this model filed a
 *  correct verdict in 4s (price) / 15s (news), where the old 550B
 *  default took 68–168s for the same calls — same verdicts. The
 *  550B Ultra stays as the first fallback: slower, but the most
 *  proven judge if the fast model ever fails. */
const DEFAULT_MODEL = "scaledown/toolcall:free";
const FALLBACK_MODEL = "nvidia/nemotron-3-ultra-550b-a55b:free";
/** Hard ceiling on judge loop steps. 1 verdict call + 1 page read fits. */
const MAX_STEPS = 8;

type CallLike = { toolCallId: string; toolName: string; input?: unknown };
type ResultLike = { toolCallId: string; toolName: string; output?: unknown };

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

/** Call a tool's execute directly (router phase). The SDK passes an
 *  options object at runtime; our executors never use it. */
type Executor = (input: Record<string, unknown>) => Promise<unknown>;
function executor(t: { execute?: unknown }): Executor | undefined {
  return typeof t.execute === "function"
    ? (t.execute as Executor)
    : undefined;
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

  if (name === "get_existing_markets") {
    if (!out.available) {
      return { summary: "Existing-market check skipped (no database).", sources: [] };
    }
    const matches = Array.isArray(out.matches)
      ? (out.matches as Record<string, unknown>[])
      : [];
    if (matches.length === 0) {
      return {
        summary: `No listed market matches this question (${String(out.total ?? 0)} listed).`,
        sources: [],
      };
    }
    return {
      summary: `${matches.length} listed market${matches.length === 1 ? "" : "s"} match${matches.length === 1 ? "es" : ""} this question: ${matches
        .map((m) => `"${str(m.question)}"`)
        .join("; ")}`,
      sources: [],
    };
  }

  return { summary: `${name} finished`, sources: [] };
}

/** Free-model candidates, best first. A candidate whose key is unset
 *  is skipped — never an error, never a hardcoded key. */
function buildModelCandidates(): { label: string; model: LanguageModel }[] {
  const candidates: { label: string; model: LanguageModel }[] = [];
  const kiloKey = process.env.KILO_API_KEY?.trim();
  const override = process.env.AGENT_MODEL?.trim();
  // Kilo serves its anonymous free router with no key at all (same
  // as /api/kilo); the key only raises the rate limit. The AI SDK
  // refuses to build a model with no apiKey, so a placeholder is
  // passed and the custom fetch strips the Authorization header
  // when there is no real key — sending a dummy Bearer would 401.
  const kiloFetch: typeof fetch = async (input, init) => {
    if (!kiloKey && init?.headers) {
      const headers = new Headers(init.headers);
      headers.delete("authorization");
      return fetch(input, { ...init, headers });
    }
    return fetch(input, init);
  };
  const kilo = (modelId: string) =>
    createOpenAI({
      baseURL: KILO_BASE_URL,
      apiKey: kiloKey || "anonymous",
      fetch: kiloFetch,
    }).chat(modelId);
  if (override) {
    candidates.push({ label: `kilo:${override}`, model: kilo(override) });
  } else {
    candidates.push({ label: `kilo:${DEFAULT_MODEL}`, model: kilo(DEFAULT_MODEL) });
    candidates.push({ label: `kilo:${FALLBACK_MODEL}`, model: kilo(FALLBACK_MODEL) });
  }
  const groqKey = process.env.GROQ_API_KEY?.trim();
  if (groqKey) {
    candidates.push({
      label: "groq:gpt-oss-120b",
      model: createOpenAI({
        baseURL: "https://api.groq.com/openai/v1",
        apiKey: groqKey,
      }).chat("openai/gpt-oss-120b"),
    });
  }
  const geminiKey =
    process.env.GEMINI_API_KEY?.trim() ||
    process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim();
  if (geminiKey) {
    candidates.push({
      label: "gemini:gemini-2.5-flash-lite",
      model: createOpenAI({
        baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/",
        apiKey: geminiKey,
      }).chat("gemini-2.5-flash-lite"),
    });
  }
  return candidates;
}

/** Evidence lines for the judge prompt, from one tool result. */
function evidenceLines(
  name: string,
  input: unknown,
  output: unknown,
): string[] {
  const inp = (input ?? {}) as Record<string, unknown>;
  const out = (output ?? {}) as Record<string, unknown>;
  if (name === "get_price") {
    if (out.error) return [`- Price: UNAVAILABLE — ${str(out.error)}`];
    return [
      `- Current price: ${str(out.symbol)} $${String(out.priceUsd)} at ${str(out.atUtc)} (source: ${str(out.source)}). The market has not ended yet, so there is no end-time price — this point proves the coin trades and the threshold is a real number.`,
    ];
  }
  if (name === "get_existing_markets") {
    if (!out.available) {
      return ["- Existing markets: database unavailable, matching skipped."];
    }
    const matches = Array.isArray(out.matches)
      ? (out.matches as Record<string, unknown>[])
      : [];
    if (matches.length === 0) {
      return [
        `- Existing markets: no listed market matches this question (${String(out.total ?? 0)} listed).`,
      ];
    }
    return [
      `- Existing markets — ${matches.length} match${matches.length === 1 ? "" : "es"} this question:`,
      ...matches.map(
        (m) =>
          `  * "${str(m.question)}" (${str(m.status)}, ends ${str(m.endsUtc)}, match ${String(m.score)})`,
      ),
    ];
  }
  if (name === "search_web") {
    if (out.error) {
      return [`- Web search for "${str(inp.query)}": FAILED — ${str(out.error)}`];
    }
    const results = Array.isArray(out.results)
      ? (out.results as Record<string, unknown>[])
      : [];
    if (results.length === 0) {
      return [`- Web search for "${str(inp.query)}": no results.`];
    }
    return [
      `- Web search for "${str(inp.query)}" (${results.length} results):`,
      ...results.slice(0, 5).map(
        (r) =>
          `  * ${str(r.title)} — ${str(r.url)} — ${str(r.snippet).slice(0, 300)}`,
      ),
    ];
  }
  return [];
}

/**
 * Evidence lines for a RESOLVE run. Same shape as evidenceLines, but
 * the price line is the end-time price — the price IS the verdict for
 * a price market — where the verify line says the market has not
 * ended yet. No existing-markets line: a resolve judges a market
 * that already exists.
 */
function resolveEvidenceLines(
  name: string,
  input: unknown,
  output: unknown,
): string[] {
  const inp = (input ?? {}) as Record<string, unknown>;
  const out = (output ?? {}) as Record<string, unknown>;
  if (name === "get_price") {
    if (out.error) return [`- End-time price: UNAVAILABLE — ${str(out.error)}`];
    return [
      `- End-time price: ${str(out.symbol)} $${String(out.priceUsd)} at ${str(out.atUtc)} (source: ${str(out.source)}). This is the verified price at the market's end time — compare it with the threshold in the question to decide YES or NO.`,
    ];
  }
  if (name === "search_web") {
    if (out.error) {
      return [`- Web search for "${str(inp.query)}": FAILED — ${str(out.error)}`];
    }
    const results = Array.isArray(out.results)
      ? (out.results as Record<string, unknown>[])
      : [];
    if (results.length === 0) {
      return [`- Web search for "${str(inp.query)}": no results.`];
    }
    return [
      `- Web search for "${str(inp.query)}" (${results.length} results):`,
      ...results.slice(0, 5).map(
        (r) =>
          `  * ${str(r.title)} — ${str(r.url)} — ${str(r.snippet).slice(0, 300)}`,
      ),
    ];
  }
  return [];
}

/**
 * Shared judge loop for verify and resolve. Runs generateText with
 * the given system prompt, prompt and route-restricted tools, trying
 * each free model candidate in turn, and extracts + normalizes the
 * submit_verdict call. Returns the normalized verdict with its step
 * count, or a specific error. The caller formats the verdict event.
 */
async function runJudge<T>(opts: {
  system: string;
  prompt: string;
  tools: ToolSet;
  normalize: (input: unknown) => T | null;
  send: (ev: unknown) => void;
  seenUrls: Set<string>;
  signal: AbortSignal;
}): Promise<
  | { ok: true; normalized: T; steps: number }
  | { ok: false; error: string }
> {
  const candidates = buildModelCandidates();
  let judgeResult: Awaited<ReturnType<typeof generateText>> | null = null;
  let lastError = "No model was available.";
  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    // Buffer this attempt's events: a failed model must not leave
    // half a run in the trace.
    const buffered: unknown[] = [];
    try {
      const result = await generateText({
        model: candidate.model,
        system: opts.system,
        prompt: opts.prompt,
        tools: opts.tools,
        temperature: 0.2,
        maxRetries: 1,
        abortSignal: opts.signal,
        // The loop: keep going while the model calls tools, stop the
        // moment it files a verdict or the step budget runs out.
        stopWhen: [isStepCount(MAX_STEPS), hasToolCall("submit_verdict")],
        onStepEnd: (step) => {
          const text = str((step as { text?: unknown }).text).trim();
          if (text) buffered.push({ t: "text", d: text });

          const calls =
            ((step as { toolCalls?: unknown }).toolCalls as CallLike[]) ?? [];
          const results =
            ((step as { toolResults?: unknown })
              .toolResults as ResultLike[]) ?? [];

          for (const call of calls) {
            if (call.toolName === "submit_verdict") continue;
            buffered.push({
              t: "tool",
              d: { name: call.toolName, input: call.input ?? {} },
            });
            const hit = results.find(
              (r) => r.toolCallId === call.toolCallId,
            );
            if (!hit) continue;
            const { summary, sources } = summarize(
              call.toolName,
              call.input,
              hit.output,
            );
            buffered.push({
              t: "result",
              d: {
                name: call.toolName,
                input: call.input ?? {},
                summary,
                sources,
              },
            });
            for (const s of sources) if (s.url) opts.seenUrls.add(s.url);
          }
        },
      });
      for (const ev of buffered) opts.send(ev);
      judgeResult = result;
      break;
    } catch (err) {
      // The client's stop button aborts the request. Not an error,
      // and never a reason to try the next model.
      if (err instanceof Error && err.name === "AbortError") throw err;
      lastError =
        err instanceof Error && err.message
          ? err.message
          : "The agent run failed.";
      if (i < candidates.length - 1) {
        opts.send({
          t: "text",
          d: `${candidate.label} failed (${lastError}). Trying the next free model…`,
        });
      }
    }
  }

  if (!judgeResult) {
    return { ok: false, error: `All models failed. Last error: ${lastError}` };
  }

  // Pull the verdict out of the steps. The model's verdict is a
  // claim; the normalize function recomputes it from the checks.
  const allCalls = (judgeResult.steps ?? []).flatMap(
    (s) =>
      (((s as { toolCalls?: unknown }).toolCalls as CallLike[]) ?? []),
  );
  const verdictCall = allCalls.find(
    (c) => c.toolName === "submit_verdict",
  );
  if (!verdictCall) {
    return {
      ok: false,
      error: `The agent stopped without a verdict (after ${judgeResult.steps?.length ?? 0} steps). Try again.`,
    };
  }

  const normalized = opts.normalize(verdictCall.input);
  if (!normalized) {
    return { ok: false, error: "The agent's verdict was not readable. Try again." };
  }

  // Every URL the model actually saw, deduped, for the audit line.
  for (const s of judgeResult.steps ?? []) {
    for (const r of ((s as { toolResults?: unknown })
      .toolResults as ResultLike[]) ?? []) {
      const out = (r.output ?? {}) as Record<string, unknown>;
      const list = Array.isArray(out.results)
        ? (out.results as Record<string, unknown>[])
        : [];
      for (const item of list) {
        const u = str(item.url);
        if (u) opts.seenUrls.add(u);
      }
      const pageUrl = str(out.url);
      if (pageUrl) opts.seenUrls.add(pageUrl);
    }
  }

  return { ok: true, normalized, steps: judgeResult.steps?.length ?? 0 };
}

export async function POST(req: Request) {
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
  if (kind !== "verify" && kind !== "resolve") {
    return NextResponse.json(
      { error: "Unknown agent kind. Expected 'verify' or 'resolve'." },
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
  // Verify needs start + end; resolve only needs the end time — the
  // market already ended, so there is no start to check.
  if (kind === "verify") {
    if (!Number.isFinite(startAtMs) || !Number.isFinite(endAtMs) || endAtMs <= 0) {
      return NextResponse.json(
        { error: "Missing or invalid start/end time." },
        { status: 400 },
      );
    }
  } else if (!Number.isFinite(endAtMs) || endAtMs <= 0) {
    return NextResponse.json(
      { error: "Missing or invalid end time." },
      { status: 400 },
    );
  }

  // The router decides BEFORE any model call and BEFORE any search.
  const decision: RouteDecision | ResolveRouteDecision =
    kind === "verify"
      ? routeVerification(question, criteria, endAtMs)
      : routeResolution(question, criteria, endAtMs);

  const tools = createAgentTools({
    firecrawlKey: process.env.FIRECRAWL_API_KEY,
    ...(kind === "verify" ? { startAtMs } : {}),
    endAtMs,
    question,
  });
  const submitVerdict =
    kind === "verify" ? createSubmitVerdictTool() : createSubmitResolveTool();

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
        // --- Resolve flow: declare the winner of an ended market. ---
        // Mirrors the verify flow below, but the router rejects a
        // market that has not ended (an error, not a verdict — the
        // caller must NOT record a cancellation), the price route
        // gathers only the end-time price, and the news route runs
        // one search. The judge files yes / no / cancel via the same
        // submit_verdict tool; normalizeResolveVerdict recomputes it
        // from the 5 checks server-side.
        if (kind === "resolve") {
          const resolveDecision = decision as ResolveRouteDecision;
          if (resolveDecision.kind === "reject") {
            send({ t: "text", d: resolveDecision.line });
            send({ t: "error", d: "The market has not ended yet." });
            return;
          }

          send({ t: "text", d: `Router: ${resolveDecision.line}` });

          type ResolveEvidenceCall = {
            name: string;
            input: Record<string, unknown>;
            output: unknown;
          };
          const runResolveTool = async (
            name: string,
            input: Record<string, unknown>,
          ): Promise<ResolveEvidenceCall> => {
            const tool = (tools as Record<string, { execute?: unknown }>)[name];
            const exec = executor(tool ?? {});
            let output: unknown = { error: `Tool ${name} is unavailable.` };
            try {
              if (exec) output = await exec(input);
            } catch (err) {
              output = {
                error: err instanceof Error ? err.message : "Tool call failed.",
              };
            }
            return { name, input, output };
          };

          const resolveEvidenceCalls: Promise<ResolveEvidenceCall>[] = [];
          if (resolveDecision.kind === "price" && resolveDecision.priceMarket) {
            // The end-time price IS the verdict for a price market.
            resolveEvidenceCalls.push(
              runResolveTool("get_price", {
                coin: resolveDecision.priceMarket.coinId,
                atMs: endAtMs,
              }),
            );
          }
          if (resolveDecision.kind === "news" && resolveDecision.searchQuery) {
            resolveEvidenceCalls.push(
              runResolveTool("search_web", { query: resolveDecision.searchQuery }),
            );
          }

          const resolveEvidence = await Promise.all(resolveEvidenceCalls);
          const resolveEvidenceText = resolveEvidence
            .flatMap((e) => resolveEvidenceLines(e.name, e.input, e.output))
            .join("\n");
          const resolveSeenUrls = new Set<string>();
          for (const e of resolveEvidence) {
            send({ t: "tool", d: { name: e.name, input: e.input } });
            const { summary, sources } = summarize(e.name, e.input, e.output);
            send({
              t: "result",
              d: { name: e.name, input: e.input, summary, sources },
            });
            for (const s of sources) if (s.url) resolveSeenUrls.add(s.url);
            const out = (e.output ?? {}) as Record<string, unknown>;
            const list = Array.isArray(out.results)
              ? (out.results as Record<string, unknown>[])
              : [];
            for (const item of list) {
              const u = str(item.url);
              if (u) resolveSeenUrls.add(u);
            }
          }

          const resolveJudgeTools: ToolSet =
            resolveDecision.kind === "price"
              ? { get_price: tools.get_price, submit_verdict: submitVerdict }
              : {
                  search_web: tools.search_web,
                  read_page: tools.read_page,
                  submit_verdict: submitVerdict,
                };

          const resolvePrompt = buildResolvePrompt(
            { question, criteria, source, endAtMs },
            {
              nowUtc: new Date().toUTCString(),
              endUtc: new Date(endAtMs).toUTCString(),
              routeLine: resolveDecision.line,
              evidence: resolveEvidenceText,
            },
          );

          const judged = await runJudge<ResolveVerdictResult>({
            system: RESOLVE_SYSTEM_PROMPT,
            prompt: resolvePrompt,
            tools: resolveJudgeTools,
            normalize: normalizeResolveVerdict,
            send,
            seenUrls: resolveSeenUrls,
            signal: req.signal,
          });
          if (!judged.ok) {
            send({ t: "error", d: judged.error });
            return;
          }
          send({
            t: "verdict",
            d: {
              verdict: judged.normalized.verdict,
              reason: judged.normalized.reason,
              checks: judged.normalized.checks,
              sources: Array.from(resolveSeenUrls),
              steps: judged.steps,
            },
          });
          return;
        }

        // --- Router verdict: garbage never reaches the model. ---
        if (decision.kind === "reject") {
          send({ t: "text", d: decision.line });
          const checks: VerifyCheck[] = VERIFY_CHECKS.map((def) => {
            const hit = (decision.failedChecks ?? []).find(
              (c) => c.id === def.id,
            );
            return {
              id: def.id,
              name: def.name,
              passed: false,
              reason: hit?.reason ?? decision.reason,
            };
          });
          send({
            t: "verdict",
            d: {
              approved: false,
              reason: decision.reason,
              checks,
              sources: [],
              steps: 0,
            },
          });
          return;
        }

        send({ t: "text", d: `Router: ${decision.line}` });

        // --- Evidence phase: parallel, deterministic, dedup-cached. ---
        // The same execute functions the judge loop calls, so a tool
        // the router already ran is never paid for twice.
        type EvidenceCall = {
          name: string;
          input: Record<string, unknown>;
          output: unknown;
        };
        const evidenceCalls: Promise<EvidenceCall>[] = [];

        const runTool = async (
          name: string,
          input: Record<string, unknown>,
        ): Promise<EvidenceCall> => {
          const tool = (tools as Record<string, { execute?: unknown }>)[name];
          const exec = executor(tool ?? {});
          let output: unknown = { error: `Tool ${name} is unavailable.` };
          try {
            if (exec) output = await exec(input);
          } catch (err) {
            output = {
              error: err instanceof Error ? err.message : "Tool call failed.",
            };
          }
          return { name, input, output };
        };

        // Existing-markets check runs on every route, in parallel.
        evidenceCalls.push(runTool("get_existing_markets", {}));
        if (decision.kind === "price" && decision.priceMarket) {
          // Verification happens at creation, before the market ends:
          // there is no end-time price yet. The current price is the
          // evidence — it proves the coin trades and the threshold is
          // a real number. (Resolution, later, checks the end time.)
          evidenceCalls.push(
            runTool("get_price", {
              coin: decision.priceMarket.coinId,
              atMs: Date.now(),
            }),
          );
        }
        if (decision.kind === "news" && decision.searchQuery) {
          evidenceCalls.push(
            runTool("search_web", { query: decision.searchQuery }),
          );
        }

        const evidence = await Promise.all(evidenceCalls);
        const evidenceText = evidence
          .flatMap((e) => evidenceLines(e.name, e.input, e.output))
          .join("\n");
        const seenUrls = new Set<string>();

        for (const e of evidence) {
          send({ t: "tool", d: { name: e.name, input: e.input } });
          const { summary, sources } = summarize(e.name, e.input, e.output);
          send({
            t: "result",
            d: { name: e.name, input: e.input, summary, sources },
          });
          for (const s of sources) if (s.url) seenUrls.add(s.url);
          const out = (e.output ?? {}) as Record<string, unknown>;
          const list = Array.isArray(out.results)
            ? (out.results as Record<string, unknown>[])
            : [];
          for (const item of list) {
            const u = str(item.url);
            if (u) seenUrls.add(u);
          }
        }

        // --- Judge: one model call, tools restricted by route. ---
        const judgeTools: ToolSet =
          decision.kind === "price"
            ? {
                get_price: tools.get_price,
                get_existing_markets: tools.get_existing_markets,
                submit_verdict: submitVerdict,
              }
            : {
                search_web: tools.search_web,
                read_page: tools.read_page,
                get_existing_markets: tools.get_existing_markets,
                submit_verdict: submitVerdict,
              };

        const prompt = buildVerifyPrompt(
          { question, criteria, source, startAtMs, endAtMs },
          {
            nowUtc: new Date().toUTCString(),
            routeLine: decision.line,
            evidence: evidenceText,
          },
        );

        const candidates = buildModelCandidates();
        let judgeResult: Awaited<ReturnType<typeof generateText>> | null = null;
        let lastError = "No model was available.";
        for (let i = 0; i < candidates.length; i++) {
          const candidate = candidates[i];
          // Buffer this attempt's events: a failed model must not
          // leave half a run in the trace.
          const buffered: unknown[] = [];
          try {
            const result = await generateText({
              model: candidate.model,
              system: VERIFY_SYSTEM_PROMPT,
              prompt,
              tools: judgeTools,
              temperature: 0.2,
              maxRetries: 1,
              abortSignal: req.signal,
              // The loop: keep going while the model calls tools, stop
              // the moment it files a verdict or the step budget
              // runs out.
              stopWhen: [isStepCount(MAX_STEPS), hasToolCall("submit_verdict")],
              onStepEnd: (step) => {
                const text = str((step as { text?: unknown }).text).trim();
                if (text) buffered.push({ t: "text", d: text });

                const calls =
                  ((step as { toolCalls?: unknown }).toolCalls as CallLike[]) ??
                  [];
                const results =
                  ((step as { toolResults?: unknown })
                    .toolResults as ResultLike[]) ?? [];

                for (const call of calls) {
                  if (call.toolName === "submit_verdict") continue;
                  buffered.push({
                    t: "tool",
                    d: { name: call.toolName, input: call.input ?? {} },
                  });
                  const hit = results.find(
                    (r) => r.toolCallId === call.toolCallId,
                  );
                  if (!hit) continue;
                  const { summary, sources } = summarize(
                    call.toolName,
                    call.input,
                    hit.output,
                  );
                  buffered.push({
                    t: "result",
                    d: {
                      name: call.toolName,
                      input: call.input ?? {},
                      summary,
                      sources,
                    },
                  });
                  for (const s of sources) if (s.url) seenUrls.add(s.url);
                }
              },
            });
            for (const ev of buffered) send(ev);
            judgeResult = result;
            break;
          } catch (err) {
            // The client's stop button aborts the request. Not an
            // error, and never a reason to try the next model.
            if (err instanceof Error && err.name === "AbortError") throw err;
            lastError =
              err instanceof Error && err.message
                ? err.message
                : "The agent run failed.";
            if (i < candidates.length - 1) {
              send({
                t: "text",
                d: `${candidate.label} failed (${lastError}). Trying the next free model…`,
              });
            }
          }
        }

        if (!judgeResult) {
          send({ t: "error", d: `All models failed. Last error: ${lastError}` });
          return;
        }

        // Pull the verdict out of the steps. The model's `approved` is
        // a claim; normalizeVerdict recomputes it from the checks.
        const allCalls = (judgeResult.steps ?? []).flatMap(
          (s) =>
            (((s as { toolCalls?: unknown }).toolCalls as CallLike[]) ?? []),
        );
        const verdictCall = allCalls.find(
          (c) => c.toolName === "submit_verdict",
        );
        if (!verdictCall) {
          send({
            t: "error",
            d: `The agent stopped without a verdict (after ${judgeResult.steps?.length ?? 0} steps). Try again.`,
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
        for (const s of judgeResult.steps ?? []) {
          for (const r of ((s as { toolResults?: unknown })
            .toolResults as ResultLike[]) ?? []) {
            const out = (r.output ?? {}) as Record<string, unknown>;
            const list = Array.isArray(out.results)
              ? (out.results as Record<string, unknown>[])
              : [];
            for (const item of list) {
              const u = str(item.url);
              if (u) seenUrls.add(u);
            }
            const pageUrl = str(out.url);
            if (pageUrl) seenUrls.add(pageUrl);
          }
        }

        send({
          t: "verdict",
          d: {
            approved: verdict.approved,
            reason: verdict.reason,
            checks: verdict.checks,
            sources: Array.from(seenUrls),
            steps: judgeResult.steps?.length ?? 0,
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
